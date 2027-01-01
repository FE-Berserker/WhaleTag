import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { LegacyGuideReview } from '../shared/ipc-types';
import {
  LEGACY_SAMPLE_FILES, SAMPLE_LOCALES, samplePackFor, type SampleFile, type SampleLocale,
} from '../shared/sample-library';
import {
  assertNotLocationRoot, assertNotProtectedDir, assertWithinAllowedRoot, assertWritableResolved, isConfiguredRoot, isReadOnlyPath,
} from './allowed-roots';
import { atomicWriteJson, syncParentDirectory } from './atomic-write';
import { withLock } from './dir-lock';
import { isKnownRoot } from './known-roots';
import { assertUnlinkedDescendant } from './meta-dir';
import { foldPath } from './path-fold';
import {
  guideEntry, previewGuideEntry, publishGuideTags, retireLinkedGuide, type PublicationGuard, type RetryAttempt,
} from './sidecar';
import { identityFromStat } from './sidecar-identity';

// The private record contains no user paths, tag values or file contents.
// All candidate names come from a trusted root and the built-in content pack.
let profile: string | undefined;

export function initGuideRecovery(userData: string): void {
  profile = path.resolve(userData);
}

function digest(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

interface GuideRecord {
  version: 1;
  id: string;
  proof: string;
  source: string;
  tagged: boolean;
  attempt: RetryAttempt;
  retiring: boolean;
  /** Existing target metadata explicitly reviewed for an unrecorded pair. */
  retainedTarget?: string;
}

const hex = (value: unknown, length = 64) =>
  typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);

function parseRecord(text: string): GuideRecord {
  const { checksum, ...record } = JSON.parse(text) as GuideRecord & { checksum: string };
  const staged = record?.attempt?.staged;
  if (checksum !== digest([record]) || record?.version !== 1 || !hex(record.id, 32) || !hex(record.proof) ||
      !hex(record.source) || typeof record.tagged !== 'boolean' || typeof record.retiring !== 'boolean' ||
      (record.retainedTarget !== undefined &&
        (!record.retiring || !hex(record.retainedTarget) || record.retainedTarget !== record.attempt?.before)) ||
      !hex(record.attempt?.before) || (staged !== undefined &&
        (!hex(staged?.identity) || typeof staged.temp !== 'string' || !/^\.whale-[a-f0-9]{32}\.tmp$/.test(staged.temp)))) {
    throw new Error('Invalid sample migration record');
  }
  return record;
}

function stat(file: string) {
  return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
}

function recordPath(root: string, from: string, to: string): string {
  if (!profile) throw new Error('Sample migration storage is unavailable');
  return path.join(profile, 'guide-' + digest([foldPath(path.resolve(root)), from, to]) + '.json');
}

// Never follow a link in the profile, replace an unrelated record, or
// interpret a read error as "there is no operation in progress".
function journal(file: string) {
  const inspect = () => {
    const info = stat(file);
    if (!stat(path.dirname(file))?.isDirectory() || (info &&
        (!info.isFile() || info.nlink !== 1n || info.size > 4096n))) {
      throw new Error('Unsafe sample migration record');
    }
    return info && [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join('/');
  };
  let revision = inspect();
  const check = () => {
    if (inspect() !== revision) throw new Error('Sample migration record changed');
  };
  const record = revision && parseRecord(fs.readFileSync(file, 'utf8'));
  check();
  return {
    record: record || undefined, check,
    async save(next: GuideRecord, validate = check) {
      validate();
      await atomicWriteJson(file, { ...next, checksum: digest([next]) }, { mode: 0o600, beforePublish: validate });
      revision = inspect();
      if (!revision) throw new Error('Sample migration record disappeared');
      await syncParentDirectory(file);
    },
    async finish() {
      check();
      await fs.promises.unlink(file);
      await syncParentDirectory(file);
    },
  };
}

export function samplePath(root: string, relativePath = ''): string {
  const target = path.join(root, ...relativePath.split('/'));
  assertUnlinkedDescendant(path.dirname(root), target);
  assertNotProtectedDir(target);
  return target;
}

export function writableSamplePath(root: string, relativePath = ''): string {
  const target = samplePath(root, relativePath);
  assertWritableResolved(target);
  return target;
}

function directoryId(dir: string) {
  const info = stat(dir);
  const id = info?.isDirectory() && identityFromStat(info);
  if (!id) throw new Error('Cannot identify sample directory: ' + dir);
  return id;
}

function removeEmptyGuideDirectory(dir: string) {
  if (isConfiguredRoot(dir)) return;
  for (const entry of [path.join(dir, '.whale'), dir]) {
    try {
      assertNotLocationRoot(entry);
      assertWritableResolved(entry);
      if (stat(entry)?.isDirectory()) fs.rmdirSync(entry);
    } catch (error) {
      if (['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
      console.warn('[onboarding] leaving old guide folder in place:', error);
      return;
    }
  }
}

/** A review grants no authority on its own. Only its main-process closure
 * can adopt this exact pair after the user confirms the two names. */
export interface GuideCandidate {
  row: LegacyGuideReview;
  verify?: () => void;
  adopt?: () => Promise<void>;
}

export async function inspectLegacyGuide(
  root: string, from: string, file: SampleFile
): Promise<GuideCandidate | null> {
  const key = recordPath(root, from, file.path);
  const store = journal(key);
  if (store.record) return null;
  const source = path.join(root, from);
  const target = path.join(root, file.path);
  const dir = path.dirname(source);
  const checkAccess = () => {
    if (!isKnownRoot(root) || !isConfiguredRoot(root) ||
        foldPath(fs.realpathSync.native(root)) !== foldPath(path.resolve(root))) {
      throw new Error('Sample location is no longer authorized');
    }
    for (const relative of [from, file.path]) {
      const name = samplePath(root, relative);
      assertWithinAllowedRoot(name);
      assertNotLocationRoot(name);
    }
    if (!stat(samplePath(root, '.whale'))?.isDirectory()) throw new Error('Missing sample metadata directory');
  };
  checkAccess();
  const a = stat(source);
  const b = stat(target);
  const identity = a?.isFile() && identityFromStat(a);
  if (!a || !identity || !b?.isFile() || identityFromStat(b) !== identity) return null;
  const row: LegacyGuideReview = { source, target, bytes: Number(a.size), modified: Number(a.mtimeMs) };
  const blocked = (reason: LegacyGuideReview['reason']) => ({ row: { ...row, reason } });
  if (a.nlink !== 2n || b.nlink !== 2n) return blocked('links');
  const rootId = directoryId(root);
  const parentId = directoryId(dir);
  const bytes = Buffer.from(file.content);
  if (a.size !== BigInt(bytes.length) || !fs.readFileSync(source).equals(bytes)) return blocked('modified');
  const origin = await previewGuideEntry(source, identity);
  const dest = await previewGuideEntry(target, identity);
  row.sourceMeta = origin.meta;
  row.targetMeta = dest.meta;
  if (isReadOnlyPath(source) || isReadOnlyPath(target)) return blocked('readOnly');
  if (origin.meta && dest.meta && !isDeepStrictEqual(origin.meta, dest.meta)) return blocked('conflict');

  const verify = () => {
    store.check();
    checkAccess();
    assertWritableResolved(source);
    assertWritableResolved(target);
    const unchanged = (st?: fs.BigIntStats) => st?.isFile() && identityFromStat(st) === identity &&
      st.nlink === 2n && st.size === a.size && st.birthtimeNs === a.birthtimeNs &&
      st.mtimeNs === a.mtimeNs && st.ctimeNs === a.ctimeNs;
    if (directoryId(root) !== rootId || directoryId(dir) !== parentId ||
        !unchanged(stat(source)) || !unchanged(stat(target)) || !fs.readFileSync(target).equals(bytes)) {
      throw new Error('Reviewed guide changed');
    }
    origin.verify();
    dest.verify();
  };
  verify();
  return {
    row, verify,
    adopt: () => withLock(key, async () => {
      verify();
      // Re-read both entries after the native prompt, even if the external
      // editor preserved all timestamps. Never accept a renderer snapshot.
      const current = await previewGuideEntry(source, identity);
      const published = await previewGuideEntry(target, identity);
      if (current.before !== origin.before || published.before !== dest.before) {
        throw new Error('Reviewed metadata changed');
      }
      const record: GuideRecord = {
        version: 1, id: randomBytes(16).toString('hex'),
        proof: guideProof(key, rootId, parentId, identity, a, file),
        source: origin.before, tagged: !!origin.meta, attempt: { before: dest.before },
        retiring: !!dest.meta || !origin.meta,
        ...(dest.meta ? { retainedTarget: dest.before } : {}),
      };
      await store.save(record, verify);
      // From this point the durable consent is recoverable on restart.
      await migrate(root, from, file, 'startup', key);
    }),
  };
}

function guideProof(
  key: string, rootId: string, parentId: string, identity: string, original: fs.BigIntStats, file: SampleFile
): string {
  return digest([path.basename(key), rootId, parentId, identity,
    String(original.birthtimeNs), String(original.mtimeNs), file.content]);
}

type Mode = 'start' | 'recover' | 'startup';
type Outcome = 'moved' | 'keep' | 'none';

/** One queue per pair. No scan for matching hard links, no link creation
 * during recovery, and no main-process path supplied by the renderer. */
export function migrateGuide(
  root: string, from: string, file: SampleFile, mode: Mode = 'start'
): Promise<Outcome> {
  const key = recordPath(root, from, file.path);
  return withLock(key, () => migrate(root, from, file, mode, key));
}

async function migrate(
  root: string, from: string, file: SampleFile, mode: Mode, key: string
): Promise<Outcome> {
  const store = journal(key);
  let record = store.record;
  if (!record && mode !== 'start') return 'none';
  const registered = mode === 'startup' || isConfiguredRoot(root);
  const source = path.join(root, from);
  const dir = path.dirname(source);
  const target = path.join(root, file.path);
  const checkAccess = () => {
    store.check();
    if (foldPath(fs.realpathSync.native(root)) !== foldPath(path.resolve(root))) {
      throw new Error('Sample root changed');
    }
    if (registered) {
      if (!isConfiguredRoot(root) || !isKnownRoot(root)) throw new Error('Sample location no longer authorized');
      assertWithinAllowedRoot(source);
      assertWithinAllowedRoot(target);
    }
    writableSamplePath(root, from);
    writableSamplePath(root, file.path);
    assertNotLocationRoot(source);
    assertNotLocationRoot(target);
  };
  checkAccess();
  const rootId = directoryId(root);
  const parentId = directoryId(dir);
  const initialSource = stat(source);
  const initialTarget = stat(target);
  const original = initialSource ?? initialTarget;
  const bytes = Buffer.from(file.content);
  const identity = original?.isFile() && identityFromStat(original);
  const changed = () => new Error('Sample guide changed during migration: ' + source);
  if (!original || !identity || original.size !== BigInt(bytes.length) ||
      !fs.readFileSync(initialSource ? source : target).equals(bytes)) {
    if (!record && initialSource && !initialTarget) return 'keep';
    throw changed();
  }
  const proof = guideProof(key, rootId, parentId, identity, original, file);
  let linked = !!initialTarget;
  let removed = !initialSource;
  const check = () => {
    checkAccess();
    if (directoryId(root) !== rootId || directoryId(dir) !== parentId) throw changed();
    const matches = (info: fs.BigIntStats | undefined) => info?.isFile() &&
      identityFromStat(info) === identity && info.size === original.size &&
      info.birthtimeNs === original.birthtimeNs && info.mtimeNs === original.mtimeNs &&
      info.nlink === (linked && !removed ? 2n : 1n);
    const a = stat(source);
    const b = stat(target);
    if ((removed ? !!a : !matches(a)) || (linked ? !matches(b) : !!b)) throw changed();
  };

  if (record) {
    if (record.proof !== proof || (removed && !record.retiring)) throw changed();
    check();
    if (!linked) {
      // No evidence that publication completed. Leave the file alone.
      // A new explicit upgrade may plan it again only after a fresh check.
      if (record.retiring || record.attempt.staged) throw changed();
      await store.finish();
      return 'none';
    }
  } else {
    if (linked || removed) throw changed();
    if (original.nlink !== 1n) return 'keep';
  }

  const origin = await guideEntry(source, check, !!record);
  if (origin.recorded && origin.recorded !== identity) throw changed();
  if (!record) {
    const dest = await guideEntry(target, check);
    if (dest.occupied) return 'keep';
    record = {
      version: 1, id: randomBytes(16).toString('hex'), proof,
      source: origin.before, tagged: !!origin.meta, attempt: { before: dest.before }, retiring: false,
    };
    check();
    await store.save(record);
    let attempted = false;
    try {
      check();
      origin.verify();
      dest.verify();
      attempted = true;
      await fs.promises.link(source, target);
    } catch (error) {
      // An independent hard link can have exactly the expected identity.
      // EEXIST proves this operation did not publish it.
      if (!attempted || (error as NodeJS.ErrnoException).code === 'EEXIST') await store.finish();
      throw error;
    }
    linked = true;
  }
  if ((!removed || origin.occupied) && origin.before !== record.source) throw changed();
  check();
  await syncParentDirectory(target);
  if (!(await fs.promises.readFile(removed ? target : source)).equals(bytes)) throw changed();
  check();
  origin.verify();

  const operation = record;
  let aborted = false;
  const guard: PublicationGuard = {
    id: 'guide/' + operation.id, identity, attempt: operation.attempt,
    check: () => {
      check();
      // Also catch in-place edits whose writer restored the old mtime.
      if (!fs.readFileSync(target).equals(bytes)) throw changed();
      origin.verify();
    },
    prepare: async (attempt) => {
      operation.attempt = attempt;
      await store.save(operation);
    },
    abort: () => { aborted = true; },
  };
  if (!operation.retiring) {
    if (origin.meta) {
      try {
        await publishGuideTags(target, origin.meta, guard);
      } catch (error) {
        // A failed rename was proven unpublished while the temp still
        // existed. Never reset the baseline after an ambiguous result.
        if (aborted) {
          operation.attempt = { before: operation.attempt.before };
          await store.save(operation);
        }
        throw error;
      }
    }
    guard.check();
    operation.retiring = true;
    await store.save(operation);
  }
  await retireLinkedGuide(source, target, operation.source, operation.tagged, guard, removed ? undefined : () => {
    // No asynchronous work between final validation and unlink.
    check();
    fs.unlinkSync(source);
    removed = true;
  }, operation.retainedTarget);
  check();
  await syncParentDirectory(source);
  await store.finish();
  if (directoryId(dir) === parentId) removeEmptyGuideDirectory(dir);
  return 'moved';
}

/** A complete pack may still have an unfinished guide. Recovery must run
 * independently of the missing-file plan and never repeat other upgrades. */
export async function recoverSampleGuides(root: string, locale: SampleLocale, startup = false): Promise<number> {
  if (!profile) return 0;
  let moved = 0;
  const pack = samplePackFor(locale);
  for (const { from, to } of LEGACY_SAMPLE_FILES[locale]) {
    const file = pack.files.find((item) => item.path === to);
    if (!file || !stat(recordPath(root, from, to))) continue;
    try {
      if (await migrateGuide(root, from, file, startup ? 'startup' : 'recover') === 'moved') moved++;
    } catch (error) {
      if (!startup) throw error;
      console.warn('[onboarding] sample guide needs review:', error);
    }
  }
  return moved;
}

/** Only registered sample locations, after the read-only list is applied.
 * Other locations are never probed. Re-selecting a location also retries. */
export async function recoverRegisteredSampleGuides(roots: readonly string[]): Promise<void> {
  if (!profile) return;
  for (const root of roots) {
    if (!isKnownRoot(root)) continue;
    for (const locale of SAMPLE_LOCALES) {
      if (foldPath(path.basename(root)) === foldPath(samplePackFor(locale).folderName)) {
        await recoverSampleGuides(root, locale, true);
      }
    }
  }
}
