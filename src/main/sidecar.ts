import path from 'path';
import { lstatSync, promises as fsp } from 'fs';
import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  META_DIR,
  FOLDER_SIDECAR_FILE,
  FOLDER_META_FILE,
  FOLDER_INDEX_FILE,
  FOLDER_FULLTEXT_FILE,
  MIGRATION_STATE_FILE,
  FOLDER_SHARE_FILE,
  LOCATION_TAG_LIBRARY_FILE,
  LOCATION_RELATIONS_FILE,
  SIDECAR_VERSION,
  type SidecarMeta,
  type AggregatedSidecar,
  mergeSidecarPatch,
} from '../shared/whale-meta';
import { atomicWriteJson, syncParentDirectory, type AtomicWriteOptions } from './atomic-write';
import { isOperationId } from '../shared/collection-receipts';
import { MAX_DIRECTORY_ENTRIES } from '../shared/recursive-limits';
import { applyTagDelta, mergeOwnership, tagFamilies } from './sidecar-tags';
import { extractTags, mergeTags } from '../shared/tags';
import { withLock } from './dir-lock';
import { withSidecarWriteLock } from './sidecar-lock';
import { entryIdentity, identityFromStat, isSafeSidecarName, ownershipIssues } from './sidecar-identity';
import { mapWithConcurrency } from './concurrency';
import {
  assertNotLocationRoot,
  assertWritable,
  assertWithinAllowedRoot,
  isReadOnlyPath,
} from './allowed-roots';
import { assertRealMetaPath, hasMetaDirSegment, metaPathIsReal } from './meta-dir';
import { CASE_INSENSITIVE_FS, foldPath } from './path-fold';
import type {
  CollectionTagEdit,
  CollectionTagResult,
  RecoverCorruptSidecarRequest,
  RecoverCorruptSidecarResult,
  ResolveSidecarOwnershipRequest,
  ResolveSidecarOwnershipResult,
  SidecarIssue,
  SidecarReadResult,
  TagEdit,
} from '../shared/ipc-types';

/**
 * Aggregated per-file sidecar store. Instead of one `<file>.json` per file
 * (which scales to thousands of tiny files in a big directory), every file's
 * tags/color/description in a directory live together in `.whale/wsd.json`,
 * keyed by basename:
 *
 *   { "version": 1, "files": { "my-file.txt": { "tags": ["work"], ... } } }
 *
 * Files with no tags/color/description are omitted entirely (sparse), so a
 * mostly-untagged directory produces no sidecar at all. Public functions keep
 * the old per-file signatures (readSidecar / writeSidecar / moveSidecar / ...),
 * so the IPC contract is unchanged — only the on-disk layout moves. See plan §6.6.
 *
 * Concurrency: each directory's wsd.json is mutated under a per-directory lock
 * (`sidecar-lock.ts`) shared by cooperating processes, so writers can't
 * interleave its read-modify-write and clobber another. Steady-state reads are
 * lock-free; the lock is taken only when a one-time legacy migration may run.
 *
 * Legacy migrations:
 *  1. The first time a directory with old per-file `<file>.json` sidecars is
 *     touched, they are folded into wsd.json and the originals deleted —
 *     lazily, per-directory, and idempotently.
 *  2. Old wsd.json entries that still carry parallel `lat`/`lng` fields (the
 *     pre-2026-06-30 storage layout) are upgraded to a single `geo:lat,lng`
 *     tag inside the `tags` array on read. The `lat`/`lng` fields are dropped
 *     from the schema; legacy data is migrated in place on first read.
 */

/** `.whale/` files that end in `.json`/`.jsonl` but are NOT legacy sidecars. */
const RESERVED_META_FILES = new Set([
  FOLDER_SIDECAR_FILE, // wsd.json
  FOLDER_META_FILE, // wsm.json
  FOLDER_INDEX_FILE, // wsi.json
  FOLDER_FULLTEXT_FILE, // wsft.jsonl
  // Migration flags only look like a legacy sidecar. Without this entry the
  // reader folded it into wsd.json and deleted it, so the flag was cleared on
  // every start and the migration re-ran (and re-backed-up) forever.
  MIGRATION_STATE_FILE,
  // The share description of a shared folder only looks like a legacy sidecar
  // too. Folding it away took the member-side share board with it.
  FOLDER_SHARE_FILE,
  // Location-owned documents likewise live beside per-directory sidecars.
  LOCATION_TAG_LIBRARY_FILE,
  LOCATION_RELATIONS_FILE,
]);
const RESERVED_META_FILES_FOLDED = new Set([...RESERVED_META_FILES].map((name) => name.toLowerCase()));

function isReservedMetaFile(name: string): boolean {
  return CASE_INSENSITIVE_FS ? RESERVED_META_FILES_FOLDED.has(name.toLowerCase()) : RESERVED_META_FILES.has(name);
}

/** Path of a directory's aggregated sidecar file. */
function wsdPath(dirPath: string): string {
  return path.join(dirPath, META_DIR, FOLDER_SIDECAR_FILE);
}

/** Legacy per-file sidecar path (`<dir>/.whale/<file>.json`) — migration only. */
function legacySidecarPath(filePath: string): string {
  return path.join(path.dirname(filePath), META_DIR, `${path.basename(filePath)}.json`);
}

type SidecarReadError = Error & { sidecarIssue?: SidecarIssue };

function attachSidecarIssue<T extends Error>(error: T, issue: SidecarIssue): T {
  (error as SidecarReadError).sidecarIssue = issue;
  return error;
}

function sidecarIssueFromError(error: unknown): SidecarIssue | null {
  return error instanceof Error
    ? ((error as SidecarReadError).sidecarIssue ?? null)
    : null;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes.toString('latin1'), 'latin1').digest('hex');
}

function corruptIssue(
  dirPath: string,
  bytes: Buffer,
  reason: 'invalid-json' | 'invalid-shape'
): SidecarIssue {
  return {
    kind: 'corrupt',
    reason,
    dirPath,
    sidecarPath: wsdPath(dirPath),
    sha256: sha256(bytes),
    size: bytes.byteLength,
  };
}

/** Parse one captured byte snapshot; all errors retain structured read details. */
function parseWsdBytes(dirPath: string, bytes: Buffer | null): AggregatedSidecar | null {
  // A crash/truncation can leave a zero-byte file. It contains no metadata to
  // preserve, so allow the normal migration/write path to rebuild it.
  if (!bytes) return null;
  const text = bytes.toString('utf8');
  if (text.trim() === '') return null;
  let parsed: {
    version?: unknown;
    files?: unknown;
    identities?: unknown;
    collectionCommits?: unknown;
  };
  try {
    parsed = JSON.parse(text) as {
      version?: unknown;
      files?: unknown;
    };
  } catch (error) {
    throw attachSidecarIssue(
      error as Error,
      corruptIssue(dirPath, bytes, 'invalid-json')
    );
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    parsed.files &&
    typeof parsed.files === 'object' &&
    !Array.isArray(parsed.files)
  ) {
    return {
      version: typeof parsed.version === 'number' ? parsed.version : SIDECAR_VERSION,
      files: parsed.files as Record<string, SidecarMeta>,
      ...(parsed.identities && typeof parsed.identities === 'object' && !Array.isArray(parsed.identities)
        ? { identities: parsed.identities as Record<string, string> } : {}),
      ...(parsed.collectionCommits && typeof parsed.collectionCommits === 'object' && !Array.isArray(parsed.collectionCommits)
        ? { collectionCommits: parsed.collectionCommits as Record<string, string> } : {}),
    };
  }
  throw attachSidecarIssue(
    new Error(`Invalid aggregated sidecar format: ${wsdPath(dirPath)}`),
    corruptIssue(dirPath, bytes, 'invalid-shape')
  );
}

/** Read the exact on-disk bytes; ENOENT is the only non-error read failure. */
async function readWsdBytes(dirPath: string): Promise<Buffer | null> {
  const target = wsdPath(dirPath);
  try {
    return await fsp.readFile(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw attachSidecarIssue(error as Error, {
      kind: 'unreadable',
      reason: 'io',
      dirPath,
      sidecarPath: target,
    });
  }
}

/** Missing or blank wsd.json is empty; malformed or unreadable data throws. */
async function loadWsd(dirPath: string): Promise<AggregatedSidecar | null> {
  return parseWsdBytes(dirPath, await readWsdBytes(dirPath));
}

/**
 * Legacy `lat`/`lng` shape (pre-2026-06-30). Kept here so we can read old
 * wsd.json entries and migrate them in place to the tag-only format.
 */
interface LegacySidecarMeta extends SidecarMeta {
  lat?: number;
  lng?: number;
}

/**
 * Migrate any legacy `lat`/`lng` field on a sidecar entry into a `geo:lat,lng`
 * tag in `tags`. The tag is the single source of truth for a file's location
 * (see `whale-meta.ts` SidecarMeta). Strip the old fields in the same
 * migration, so a subsequent read need not rewrite the file a second time.
 */
function migrateLatLngToTag(meta: LegacySidecarMeta): SidecarMeta {
  if (!('lat' in meta || 'lng' in meta)) return meta;
  const { lat, lng, ...rest } = meta;
  if (typeof lat !== 'number' || typeof lng !== 'number' ||
      Number.isNaN(lat) || Number.isNaN(lng)) return rest;
  // Keep a manually assigned location, even when its coordinates differ.
  const existing = meta.tags ?? [];
  if (existing.some((t) => t.startsWith('geo:'))) return rest;
  const geoTag = `geo:${lat.toFixed(6)},${lng.toFixed(6)}`;
  return { ...rest, tags: [...existing, geoTag] };
}

/**
 * Scan a files map for legacy lat/lng entries, rewrite each migrated entry,
 * and persist back to wsd.json if anything changed. No-op when the data is
 * already in the tag-only format.
 */
async function migrateLatLngInPlace(
  dirPath: string,
  doc: AggregatedSidecar
): Promise<AggregatedSidecar> {
  const { files } = doc;
  let next: Record<string, SidecarMeta> | undefined;
  for (const name of Object.keys(files)) {
    const meta = files[name];
    if (!('lat' in meta || 'lng' in meta)) continue;
    next ??= { ...files };
    setEntry(next, name, migrateLatLngToTag(meta as LegacySidecarMeta));
  }
  if (!next) return doc;
  // A read-only location must not be modified by a READ (same rule as
  // migrateLegacySidecars below): hand back the migrated map in memory only.
  // Persisting here used to throw on truly read-only media, and because that
  // error carried no sidecar issue the whole directory's tags looked lost.
  // The legacy fields are re-migrated on every load, cheaply. A `.whale` that
  // is a link gets the same treatment: the tags stay readable, nothing is
  // written through the link (meta-dir.ts).
  if (isReadOnlyPath(dirPath) || !metaPathIsReal(dirPath, wsdPath(dirPath))) {
    return { ...doc, files: next };
  }
  // Pre-lock migrated snapshot: the answer of last resort if wsd.json
  // disappears before the locked re-read (see below).
  const snapshot = { ...doc, files: next };
  return withSidecarWriteLock(dirPath, async () => {
    // Re-read inside the lock and migrate the current map, not the stale keys
    // from the lock-free snapshot: a concurrent write may add/remove entries.
    const fresh = await loadWsd(dirPath);
    if (!fresh?.files) {
      // The sidecar vanished between the snapshot and this locked re-read
      // (concurrent delete / rename). Returning {} would read as "this
      // directory has no files at all" and hide every tag; return the
      // already-migrated snapshot instead. Nothing is persisted here, so the
      // deletion is not resurrected.
      return snapshot;
    }
    const merged: Record<string, SidecarMeta> = { ...fresh.files };
    for (const name of Object.keys(merged)) {
      setEntry(merged, name, migrateLatLngToTag(merged[name] as LegacySidecarMeta));
    }
    await persistWsd(dirPath, merged, fresh.identities, fresh.collectionCommits);
    return { ...fresh, files: merged };
  });
}

/** True when a sidecar carries no useful data (omit it to keep the store sparse). */
function isSidecarEmpty(meta: SidecarMeta): boolean {
  return (
    (!meta.tags || meta.tags.length === 0) &&
    !meta.color &&
    !meta.description &&
    !meta.created &&
    !meta.modified
  );
}

/**
 * Writes (or removes) a directory's wsd.json from a full files map. An empty
 * map normally deletes the file. Keep it when it proves a collection tag
 * clear or prevents retained legacy sidecars from resurfacing on next read.
 *
 * Every sidecar write of this module funnels through here, so this is where
 * the metadata path itself is checked: a `.whale` that is a link would send
 * the tags — the user's data — somewhere else, and a removal here would delete
 * somebody else's file (meta-dir.ts).
 */
async function persistWsd(
  dirPath: string,
  files: Record<string, SidecarMeta>,
  identities?: Record<string, string>,
  collectionCommits?: Record<string, string>,
  beforePublish?: () => void,
  preparePublish?: AtomicWriteOptions['preparePublish']
): Promise<void> {
  const target = wsdPath(dirPath);
  assertRealMetaPath(dirPath, target);
  const hasCommits = collectionCommits && Object.keys(collectionCommits).length > 0;
  if (!hasCommits && Object.keys(files).length === 0) {
    const legacy = await readLegacySidecars(dirPath);
    if (legacy.paths.length === 0) {
      beforePublish?.();
      await fsp.rm(target, { force: true });
      return;
    }
    // Recovery deliberately preserves legacy files. Keep the empty aggregate
    // as a tombstone instead of letting loadFilesOrMigrate import them again.
    await atomicWriteJson(target, { version: SIDECAR_VERSION, files: {} }, { beforePublish });
    return;
  }
  const active = identities && Object.fromEntries(
    Object.entries(identities).filter(([name]) => hasEntry(files, name))
  );
  await atomicWriteJson(target, {
    version: SIDECAR_VERSION, files,
    ...(active && Object.keys(active).length ? { identities: active } : {}),
    ...(hasCommits ? { collectionCommits } : {}),
  }, { beforePublish, preparePublish });
}

interface LegacySidecarSnapshot {
  files: Record<string, SidecarMeta>;
  /** Legacy files that parsed — safe to fold in and then remove. */
  paths: string[];
  /** Legacy files that are NOT valid JSON — preserved (renamed), never dropped. */
  corrupt: string[];
}

async function legacyPaths(dirPath: string): Promise<string[]> {
  const metaDir = path.join(dirPath, META_DIR);
  let names: string[];
  try {
    names = await fsp.readdir(metaDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  // Old sidecars were `<basename>.json`; skip the reserved index/meta files and
  // anything that isn't `.json` (e.g. wsft.jsonl, thumbnails).
  return names
    .filter((n) => n.endsWith('.json') && !isReservedMetaFile(n))
    .map((n) => path.join(metaDir, n));
}

/** Read legacy sidecars without changing them; IO errors abort the caller. */
async function readLegacySidecars(
  dirPath: string,
  requested?: ReadonlySet<string>
): Promise<LegacySidecarSnapshot> {
  const paths = await legacyPaths(dirPath);
  const files: Record<string, SidecarMeta> = {};
  const parsedPaths: string[] = [];
  const corruptPaths: string[] = [];
  for (const filePath of paths) {
    const baseName = path.basename(filePath, '.json');
    if (requested) {
      if (!requested.has(baseName)) continue;
      assertRealMetaPath(dirPath, filePath);
    }
    // Read errors must abort a recovery/migration rather than hiding metadata
    // behind a newly-written aggregate.
    const raw = await fsp.readFile(filePath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Do NOT drop it: a malformed legacy sidecar still holds the only copy of
      // that file's tags. The caller preserves these (renamed out of the way).
      corruptPaths.push(filePath);
      continue;
    }
    if (parsed && typeof parsed === 'object') {
      const meta = parsed as SidecarMeta;
      if (!isSidecarEmpty(meta)) setEntry(files, baseName, meta);
      parsedPaths.push(filePath);
    } else {
      // Valid JSON but not an object: unusable, but keep the bytes anyway.
      corruptPaths.push(filePath);
    }
  }
  return { files, paths: parsedPaths, corrupt: corruptPaths };
}

/**
 * One-time legacy migration: folds any old per-file `<file>.json` sidecars in
 * this directory into wsd.json and deletes the originals. Returns the merged
 * files map (empty if there was nothing to migrate). The caller MUST hold the
 * directory lock — this does read-modify-write on disk.
 */
async function migrateLegacySidecars(
  dirPath: string
): Promise<Record<string, SidecarMeta>> {
  const legacy = await readLegacySidecars(dirPath);
  if (legacy.paths.length === 0 && legacy.corrupt.length === 0) {
    return legacy.files;
  }

  // Persist the merged map (if non-empty), then remove ONLY the legacy files
  // that actually parsed. A malformed legacy sidecar is the only copy of that
  // file's tags: rename it out of the `.json` namespace so the migration never
  // re-runs, but keep the bytes recoverable.
  await persistWsd(dirPath, legacy.files);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await Promise.all(
    legacy.paths.map(async (filePath) => {
      try {
        await fsp.rm(filePath, { force: true });
      } catch (error) {
        // Deletion failed (EBUSY / EPERM). Leaving `<file>.json` in place
        // makes the next load re-import it — potentially resurrecting tags
        // the user has since removed. Move it out of the `.json` namespace
        // instead; the bytes stay recoverable.
        try {
          await fsp.rename(filePath, `${filePath}.migrated-${stamp}`);
          console.warn(
            `[sidecar] moved unremovable legacy sidecar aside as ${path.basename(filePath)}.migrated-${stamp}`
          );
        } catch (renameError) {
          console.warn(
            `[sidecar] could not remove or quarantine legacy sidecar ${filePath}:`,
            error,
            renameError
          );
        }
      }
    })
  );
  await Promise.all(
    legacy.corrupt.map(async (filePath) => {
      try {
        await fsp.rename(filePath, `${filePath}.corrupt-${stamp}`);
        console.warn(
          `[sidecar] preserved malformed legacy sidecar as ${path.basename(filePath)}.corrupt-${stamp}`
        );
      } catch (error) {
        // Leave it in place: the next load retries (and never deletes it).
        console.warn(
          `[sidecar] could not preserve malformed legacy sidecar ${filePath}:`,
          error
        );
      }
    })
  );
  return legacy.files;
}

/** A file's sidecar as stored in a directory's `files` map. */
type SidecarFiles = Record<string, SidecarMeta>;

/**
 * Own-property lookup. A `files` map is a plain object parsed from JSON, so a
 * file named `constructor`, `toString` or `__proto__` would otherwise resolve
 * to a member of `Object.prototype` instead of "no sidecar" — and a function
 * value is not cloneable over IPC, which failed the whole folder's read.
 */
function ownEntry(
  files: SidecarFiles | null | undefined,
  name: string
): SidecarMeta | undefined {
  if (!files || !Object.prototype.hasOwnProperty.call(files, name)) return undefined;
  return files[name];
}

function hasEntry(files: SidecarFiles, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(files, name);
}

/**
 * Defines — never assigns — an entry. Map keys are file names the user
 * controls, and `files['__proto__'] = meta` would swap the object's prototype
 * instead of adding an entry, so the sidecar vanished at the next
 * `JSON.stringify`.
 */
function setEntry(files: SidecarFiles, name: string, meta: SidecarMeta): void {
  Object.defineProperty(files, name, {
    value: meta,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Loads a directory's files map, migrating legacy per-file sidecars on the
 * first miss. The caller MUST hold the directory lock whenever wsd.json may be
 * absent (i.e. the migration path can run).
 */
async function loadFilesOrMigrate(dirPath: string): Promise<AggregatedSidecar> {
  const wsd = await loadWsd(dirPath);
  return wsd ?? { version: SIDECAR_VERSION, files: await migrateLegacySidecars(dirPath) };
}

/** A missing aggregate is common. Only take a disk lock when a real migration
 * is possible. Recheck the aggregate after the probe in case another process
 * just folded the legacy files into it. Never write through a linked .whale. */
async function readAfterMiss(dir: string): Promise<AggregatedSidecar> {
  if (isReadOnlyPath(dir) || !metaPathIsReal(dir, wsdPath(dir))) {
    return { version: SIDECAR_VERSION, files: (await readLegacySidecars(dir)).files };
  }
  if ((await legacyPaths(dir)).length === 0) {
    return (await loadWsd(dir)) ?? { version: SIDECAR_VERSION, files: {} };
  }
  return withSidecarWriteLock(dir, () => loadFilesOrMigrate(dir));
}

/** A rename, removal or recovery in an untagged directory is a no-op. */
async function hasMetaDir(dir: string): Promise<boolean> {
  try {
    await fsp.lstat(path.join(dir, META_DIR));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Reads a file's sidecar; null if the file has none. Triggers migration on miss. */
export async function readSidecar(
  filePath: string
): Promise<SidecarMeta | null> {
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  return ownEntry(await readSidecars(dir, [name]), name) ?? null;
}

interface SidecarsCoreResult {
  result: SidecarReadResult;
  /** True only for unchanged, fully parsed aggregated data. */
  reusable?: boolean;
  /** Original error retained solely for the legacy throwing wrapper. */
  error?: unknown;
}

function failedSidecarRead(error: unknown): SidecarsCoreResult {
  const issue = sidecarIssueFromError(error);
  if (!issue) throw error;
  return { result: { sidecars: {}, issues: [issue] }, error };
}

async function readSidecarsCore(
  dirPath: string,
  names: string[],
  bytes?: Buffer | null
): Promise<SidecarsCoreResult> {
  try {
    const wsd = bytes === undefined ? await loadWsd(dirPath) : parseWsdBytes(dirPath, bytes);
    const doc = await migrateLatLngInPlace(dirPath, wsd ?? await readAfterMiss(dirPath));
    const issues = await ownershipIssues(dirPath, doc, names);
    const withheld = new Set(issues.map((issue) => issue.sourceName));
    const sidecars: Record<string, SidecarMeta> = {};
    for (const name of names) {
      if (withheld.has(name)) continue;
      const meta = ownEntry(doc.files, name);
      if (meta) setEntry(sidecars, name, meta);
    }
    // Even byte-identical sidecars and name lists can now refer to different objects.
    return { result: { sidecars, issues }, reusable: doc === wsd && !doc.identities };
  } catch (error) {
    return failedSidecarRead(error);
  }
}

// One bounded, immutable IPC response. Reads always open wsd.json again:
// external editors can preserve its length and mtime, and .whale events
// are deliberately ignored by the directory watcher. Writes never use this.
let lastProjection: { dir: string; names: string; bytes: Buffer; json: string } | undefined;
const MAX_PROJECTION_BYTES = 8 * 1024 * 1024;

export async function directorySidecars(dir: string, namesJson: string): Promise<string> {
  const names: unknown = JSON.parse(namesJson);
  if (!Array.isArray(names) || names.length > MAX_DIRECTORY_ENTRIES ||
      !names.every((name) => typeof name === 'string')) {
    throw new Error('Invalid directory sidecar names');
  }
  let bytes: Buffer | null;
  try {
    bytes = await readWsdBytes(dir);
  } catch (error) {
    return JSON.stringify(failedSidecarRead(error).result);
  }
  const hit = lastProjection;
  if (bytes && hit?.dir === dir && hit.names === namesJson && hit.bytes.equals(bytes)) return hit.json;
  const { result, reusable } = await readSidecarsCore(dir, names, bytes);
  const json = JSON.stringify(result);
  if (bytes && reusable && bytes.byteLength + 2 * (json.length + namesJson.length) <= MAX_PROJECTION_BYTES) {
    lastProjection = { dir, names: namesJson, bytes, json };
  }
  return json;
}

/** Detailed read: report corrupt/unreadable wsd.json without discarding healthy peers. */
export async function readSidecarsDetailed(
  dirPath: string,
  names: string[]
): Promise<SidecarReadResult> {
  return (await readSidecarsCore(dirPath, names)).result;
}

/**
 * A collection may refresh an old search row, never migrate the underlying
 * metadata. Keep the aggregate authoritative (including an empty tombstone),
 * project legacy coordinates in memory, and check BOTH ends of a pending
 * rename. Even if the original left this directory, a stored identity on its
 * old name still cannot authorize the replacement.
 */
export async function readCollectionSidecars(
  dir: string,
  identities: ReadonlyMap<string, string>
): Promise<{ sidecars: SidecarFiles; blocked: Set<string> }> {
  const names = [...identities.keys()];
  assertRealMetaPath(dir, wsdPath(dir));
  let doc = await loadWsd(dir);
  if (!doc) {
    const legacy = await readLegacySidecars(dir, new Set(names));
    // A concurrent migration may have removed the requested legacy files.
    doc = await loadWsd(dir);
    if (!doc) {
      if (legacy.corrupt.length) throw new Error('Unreadable legacy collection sidecar');
      doc = { version: SIDECAR_VERSION, files: legacy.files };
    }
  }
  const conflicts = await ownershipIssues(dir, doc, names);
  const blocked = new Set(conflicts.flatMap(({ sourceName, targetName }) => [sourceName, targetName]));
  // As on write, a hard-link conflict with no unique target blocks the batch.
  if (blocked.has('')) return { sidecars: {}, blocked: new Set(names) };
  const sidecars: SidecarFiles = {};
  for (const [name, identity] of identities) {
    if (blocked.has(name) || !hasEntry(doc.files, name)) continue;
    if (doc.identities && Object.hasOwn(doc.identities, name) && doc.identities[name] !== identity) {
      blocked.add(name);
      continue;
    }
    const meta = doc.files[name];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
        (meta.tags !== undefined && (!Array.isArray(meta.tags) || meta.tags.some((tag) => typeof tag !== 'string')))) {
      throw new Error('Invalid collection sidecar entry');
    }
    setEntry(sidecars, name, migrateLatLngToTag(meta));
  }
  return { sidecars, blocked };
}

// A sparse entry may disappear after clearing its last tag. Hash the key
// too, so proving that write does not keep the cleared filename in plaintext.
function commitSlot(name: string): string {
  return createHash('sha256').update(foldPath(name)).digest('hex');
}

function commitDigest(operationId: string, name: string, identity: string, meta?: SidecarMeta): string {
  return createHash('sha256').update(JSON.stringify([operationId, name, identity, meta ?? null])).digest('hex');
}

/** Explicit edits retire the previous receipt even if they restore the old
 * tags later. Unrelated files retain their own most recent receipt. */
function withoutCommits(doc: AggregatedSidecar, names: readonly string[]): Record<string, string> | undefined {
  if (!doc.collectionCommits) return;
  const next = { ...doc.collectionCommits };
  for (const name of names) delete next[commitSlot(name)];
  return next;
}

/** Read-only recovery after a lost IPC reply. The caller fences the directory
 * and paths. No lock, legacy migration or filename-only matching is allowed.
 * Missing evidence leaves the result unknown, never safe to replay. */
export async function readCollectionCommits(
  dir: string, names: readonly string[], operationId: string
): Promise<Map<string, { identity: string; tags: string[] }>> {
  if (!isOperationId(operationId) || !names.every(isSafeSidecarName)) {
    throw new Error('Invalid collection commit lookup');
  }
  const found = new Map<string, { identity: string; tags: string[] }>();
  assertRealMetaPath(dir, wsdPath(dir));
  const bytes = await readWsdBytes(dir);
  const doc = parseWsdBytes(dir, bytes);
  if (!bytes || !doc?.collectionCommits) return found;
  const commits = doc.collectionCommits;
  const candidates = [...new Set(names)].filter((name) => Object.hasOwn(commits, commitSlot(name)));
  const conflicts = await ownershipIssues(dir, doc, candidates);
  const blocked = new Set(conflicts.flatMap(({ sourceName, targetName }) => [sourceName, targetName]));
  if (blocked.has('')) return found;
  await mapWithConcurrency(candidates, 16, async (name) => {
    if (blocked.has(name)) return;
    const identity = await entryIdentity(dir, name);
    if (!identity) return;
    const meta = ownEntry(doc.files, name);
    if (hasEntry(doc.files, name)) {
      if (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
          !doc.identities || !Object.hasOwn(doc.identities, name) || doc.identities[name] !== identity ||
          (meta.tags !== undefined && (!Array.isArray(meta.tags) || meta.tags.some((t) => typeof t !== 'string')))) return;
    } else if (doc.identities && Object.hasOwn(doc.identities, name)) {
      return;
    }
    if (commits[commitSlot(name)] === commitDigest(operationId, name, identity, meta)) {
      found.set(name, { identity, tags: meta?.tags ?? [] });
    }
  });
  // Another process can replace the aggregate during the filesystem checks.
  if (found.size) {
    assertRealMetaPath(dir, wsdPath(dir));
    if (!(await readWsdBytes(dir))?.equals(bytes)) found.clear();
  }
  return found;
}

/** Compatibility wrapper: retain the original throwing read contract. */
export async function readSidecars(
  dirPath: string,
  names: string[]
): Promise<Record<string, SidecarMeta>> {
  const core = await readSidecarsCore(dirPath, names);
  if (core.error !== undefined) throw core.error;
  return core.result.sidecars;
}

/**
 * Reads sidecars for an arbitrary set of file paths (potentially across
 * multiple directories) in a single round trip. Returns `path -> meta`
 * where the key is the full input path and missing entries are omitted.
 *
 * The H.24 recursive scan (`DirectoryContentContextProvider`, depth > 1)
 * previously called `readSidecards(dir, names)` once per parent directory
 * via `ipcApi.readSidecards`, which cost 50+ IPCs for a 50-subdir scan.
 * This new function groups the inputs by parent, then delegates to the
 * existing per-directory fast path so the wsd.json-read amortization is
 * preserved while collapsing 50 IPCs into 1.
 *
 * **Legacy per-file sidecars**: Whale's aggregated `wsd.json` is created
 * lazily when a tag is first written to a file in that directory, so a
 * freshly-scanned subdir usually has no wsd.json yet even though its files
 * may carry *legacy* per-file sidecars (`.whale/<file>.json` from older code
 * paths). They are covered without a second pass: when a directory has no
 * wsd.json, the per-directory read runs the under-lock slow path
 * (`loadFilesOrMigrate`) that folds the legacy files into its result -- and
 * into wsd.json, or in memory only for a read-only location.
 *
 * Empty / unknown paths are skipped silently -- they correspond to files
 * that no longer exist on disk between `listDirectoryRecursive` and the
 * sidecar read.
 */
export async function readSidecardsForPathsDetailed(
  filePaths: readonly string[]
): Promise<SidecarReadResult> {
  if (filePaths.length === 0) return { sidecars: {}, issues: [] };

  // Group by parent directory and read each directory once.
  // Read each directory in parallel -- `readSidecars` is internally
  // concurrency-safe (its per-dir lock only blocks writes to the same
  // `.whale/wsd.json`). For 50 subdirs this turns a 50-IPC sequential
  // scan into 1 IPC.
  const byDir = new Map<string, string[]>();
  for (const fp of filePaths) {
    if (!fp) continue;
    const dir = path.dirname(fp);
    const name = path.basename(fp);
    let bucket = byDir.get(dir);
    if (!bucket) {
      bucket = [];
      byDir.set(dir, bucket);
    }
    bucket.push(name);
  }
  const dirEntries = Array.from(byDir.entries());
  const perDir = await Promise.allSettled(
    dirEntries.map(([dir, names]) => readSidecarsDetailed(dir, names))
  );
  const issues: SidecarIssue[] = [];
  perDir.forEach((result, i) => {
    if (result.status === 'rejected') {
      console.error(
        '[sidecar] Bulk read failed for one directory; preserving other results:',
        dirEntries[i][0],
        result.reason
      );
    } else {
      issues.push(...result.value.issues);
    }
  });

  // Stitch back to the input paths by name -> result lookup. We can't
  // reuse `readSidecards`'s `name -> meta` shape directly because two
  // different paths can share a basename (e.g. `a/notes.md` and
  // `b/notes.md`), so we walk the original `filePaths` list and look
  // up each name in its dir's result.
  const dirIndex = new Map<string, number>();
  dirEntries.forEach(([dir], i) => dirIndex.set(dir, i));
  const out: Record<string, SidecarMeta> = {};
  for (const fp of filePaths) {
    if (!fp) continue;
    const name = path.basename(fp);
    const idx = dirIndex.get(path.dirname(fp));
    if (idx === undefined) continue;
    const result = perDir[idx];
    // A corrupt/unreadable directory is reported once and is not retried once
    // per file; healthy directories still flow into the partial result.
    if (result.status === 'rejected') continue;
    // Ownership issues withhold only the affected entry, not its healthy peers.
    const meta = ownEntry(result.value.sidecars, name);
    if (meta) out[fp] = meta;
  }

  // Pass 2 was a per-file legacy fallback for the names pass 1 did not cover.
  // It is gone: `readSidecarsDetailed` already runs the under-lock slow path
  // (`loadFilesOrMigrate`) whenever a directory has no wsd.json, which folds
  // every legacy `.whale/<name>.json` into its result (and into wsd.json; in
  // a read-only location they are parsed in memory instead). So the old
  // fallback could only ever re-read a name that was genuinely untagged —
  // once per file, with a wsd.json read, a directory lock and a failing
  // readdir each time. A recursive scan of a never-tagged directory paid
  // that for every file it listed.

  return { sidecars: out, issues };
}

/** Compatibility wrapper: recursive callers keep the original path -> meta shape. */
export async function readSidecardsForPaths(
  filePaths: readonly string[]
): Promise<Record<string, SidecarMeta>> {
  return (await readSidecardsForPathsDetailed(filePaths)).sidecars;
}

/** Write the captured bytes to a new exclusive backup and flush them before recovery. */
async function writeSidecarBackup(
  target: string,
  bytes: Buffer,
  digest: string,
  reason: 'corrupt' | 'ownership'
): Promise<string> {
  const stem = `${target}.${reason}-${Date.now()}-${digest.slice(0, 12)}`;
  for (let collision = 0; ; collision++) {
    const backupPath = `${stem}${collision === 0 ? '' : `-${collision}`}.bak`;
    assertWithinAllowedRoot(backupPath);
    let handle;
    try {
      handle = await fsp.open(backupPath, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    try {
      // Writing the captured snapshot (rather than copyFile) guarantees the
      // backup is byte-identical even if an external process touches the original.
      // Node's FileHandle.writeFile rejects Buffer's generic ArrayBufferLike
      // flavour under strict TS 5.7 typed-array types; a view over the same
      // bytes is zero-copy and satisfies Uint8Array.
      await handle.writeFile(
        new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      );
      await handle.datasync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await fsp.rm(backupPath, { force: true }).catch(() => undefined);
      throw error;
    }
    try {
      await handle.close();
    } catch (error) {
      await fsp.rm(backupPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return backupPath;
  }
}

/**
 * Explicit, user-confirmed recovery for one corrupt wsd.json. The original is
 * re-read and fingerprint-checked under the directory lock, backed up with an
 * exclusive create + datasync, then replaced atomically with a valid empty
 * aggregate. Readable legacy entries are retained in that aggregate without
 * modifying or deleting the legacy files, so recovery cannot hide old tags.
 */
export async function recoverCorruptSidecar({
  dirPath,
  expectedSha256,
}: RecoverCorruptSidecarRequest): Promise<RecoverCorruptSidecarResult> {
  const target = wsdPath(dirPath);
  assertWithinAllowedRoot(dirPath);
  assertWithinAllowedRoot(target);
  // The backup lands beside wsd.json and the rewrite replaces it: neither may
  // go through a linked `.whale`.
  assertRealMetaPath(dirPath, target);
  if (!(await hasMetaDir(dirPath))) return { status: 'not-corrupt' };
  return withSidecarWriteLock(dirPath, async () => {
    const bytes = await readWsdBytes(dirPath);
    // Valid, blank, and missing sidecars need no recovery. In particular this
    // makes a concurrent second confirmation a zero-write no-op.
    let healthy = true;
    try {
      parseWsdBytes(dirPath, bytes);
    } catch (error) {
      if (sidecarIssueFromError(error)?.kind !== 'corrupt') throw error;
      healthy = false;
    }
    if (healthy) return { status: 'not-corrupt' };
    if (!bytes) throw new Error('Corrupt sidecar classification requires captured bytes');

    const digest = sha256(bytes);
    if (digest !== expectedSha256) return { status: 'conflict' };
    const backupPath = await writeSidecarBackup(target, bytes, digest, 'corrupt');
    // Merge readable legacy metadata into the valid aggregate without deleting
    // the legacy files. Leaving an empty aggregate here would otherwise hide
    // those old tags forever because loadFilesOrMigrate prefers any wsd.json.
    const legacy = await readLegacySidecars(dirPath);
    await atomicWriteJson(target, { version: SIDECAR_VERSION, files: legacy.files });
    return { status: 'recovered', backupPath };
  });
}

/** A replacement must never inherit the hidden entry via a read-modify-write,
 * including from the MCP layer or best-effort file-operation cleanup. */
async function assertOwnership(
  dir: string, doc: AggregatedSidecar, names: string[], renamedTo?: string
): Promise<void> {
  const pending = await ownershipIssues(dir, doc, names, true);
  for (const issue of pending) {
    if (renamedTo && !issue.blocked && issue.targetName === renamedTo) continue;
    throw new Error('Sidecar ownership needs review: ' + issue.sourceName);
  }
}

/** Moving the original out of this directory or deleting it would destroy
 * the evidence that prevents a replacement from inheriting its approval.
 * Check before the user-file operation, while both ends are still observable. */
export async function assertNoPendingOwnership(filePath: string): Promise<void> {
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  if (!metaPathIsReal(dir, wsdPath(dir))) return;
  const doc = await loadWsd(dir);
  if (!doc?.identities) return;
  const id = await entryIdentity(dir, name);
  if (!Object.hasOwn(doc.identities, name) && (!id || !Object.values(doc.identities).includes(id))) return;
  if ((await ownershipIssues(dir, doc, [name])).length) {
    throw new Error('Sidecar ownership needs review: ' + name);
  }
}

/** Update evidence only for explicit writes. In particular, never adopt a
 * historical name or a disputed sibling just because the same map was saved. */
async function persistEdits(
  dir: string, doc: AggregatedSidecar, next: SidecarFiles, names: string[],
  beforePublish?: () => void, retry?: PublicationGuard
): Promise<void> {
  const identities = { ...doc.identities };
  await mapWithConcurrency([...new Set(names)], 16, async (name) => {
    if (!hasEntry(next, name)) return;
    const id = await entryIdentity(dir, name);
    if (id) {
      Object.defineProperty(identities, name, { value: id, enumerable: true, configurable: true });
    }
  });
  const commits = withoutCommits(doc, names) ?? {};
  if (retry) {
    const name = names[names.length - 1];
    if (identities[name] !== retry.identity) throw new RetryNeedsReview('Destination changed');
    commits[commitSlot(name)] = retryReceipt(retry, name, next[name]);
  }
  const staged = retry && prepareRetry(dir, doc, names, retry);
  await persistWsd(dir, next, identities, commits, staged ? () => {
    beforePublish?.();
    staged.check();
  } : beforePublish, staged?.prepare);
}

/** A user confirms one specific association. Re-discover it under the same
 * directory lock as every other writer. No filenames or tags from the dialog
 * are authoritative, and neither of the two user files is changed. */
export async function resolveSidecarOwnership({
  dirPath: dir, sourceName, targetName, token, workflowValues,
}: ResolveSidecarOwnershipRequest): Promise<ResolveSidecarOwnershipResult> {
  if (!isSafeSidecarName(sourceName) || !isSafeSidecarName(targetName) ||
      sourceName === targetName || hasMetaDirSegment(dir)) {
    throw new Error('Refused: invalid ownership paths');
  }
  assertWithinAllowedRoot(dir);
  assertWritable(dir);
  const target = wsdPath(dir);
  assertRealMetaPath(dir, target);
  assertWithinAllowedRoot(target);
  for (const name of [sourceName, targetName]) {
    const file = path.join(dir, name);
    assertWithinAllowedRoot(file);
    assertNotLocationRoot(file);
    assertWritable(file);
  }
  if (!(await hasMetaDir(dir))) return { status: 'conflict' };
  return withSidecarWriteLock(dir, async () => {
    const bytes = await readWsdBytes(dir);
    const doc = parseWsdBytes(dir, bytes);
    if (!bytes || !doc?.identities) return { status: 'conflict' };
    const matches = async () => (await ownershipIssues(dir, doc, [sourceName, targetName]))
      .some((issue) => issue.sourceName === sourceName && issue.targetName === targetName &&
        issue.token === token && !issue.blocked && !issue.readOnly);
    if (!await matches()) return { status: 'conflict' };
    const next = { ...doc.files };
    const merged = mergeOwnership(next[sourceName], ownEntry(next, targetName) ?? {}, workflowValues);
    delete next[sourceName];
    setEntry(next, targetName, merged);
    const backupPath = await writeSidecarBackup(target, bytes, sha256(bytes), 'ownership');
    // An external rename is not serialized by the sidecar lock. Revalidate
    // after flushing the backup and keep it even if the commit must stop.
    assertRealMetaPath(dir, target);
    if (!(await readWsdBytes(dir))?.equals(bytes) || !await matches()) return { status: 'conflict' };
    const identities = { ...doc.identities, [targetName]: doc.identities[sourceName] };
    await persistWsd(dir, next, identities, withoutCommits(doc, [sourceName, targetName]));
    return { status: 'resolved', backupPath };
  });
}

/**
 * Applies a patch to a file's sidecar (creates `.whale/` if needed): the named
 * fields replace their stored values, the others stay. The entry is removed
 * once nothing is left — clearing the last field is how an entry is deleted.
 */
export async function writeSidecar(
  filePath: string,
  meta: SidecarMeta
): Promise<void> {
  return writeSidecars([{ filePath, meta }]);
}

/**
 * Write several sidecar entries with one read-modify-write per directory.
 * Importing a batch onto a task column used to issue one IPC + one complete
 * wsd.json rewrite per file; the directory lock correctly serialized those
 * writes, but also made the repeated disk work quadratic for a large batch.
 * Grouping here preserves the same patch semantics and atomic persistWsd
 * boundary while doing the shared directory work only once.
 *
 * Each `meta` is a PATCH, not the next entry (`mergeSidecarPatch`): a write
 * replaces the fields it names and leaves every other field as stored. A
 * writer that saves a description therefore cannot drop the file's tags.
 */
export async function writeSidecars(
  updates: readonly { filePath: string; meta: SidecarMeta }[]
): Promise<void> {
  for (const [dir, group] of groupSidecars(updates)) {
    await commitDirectory(dir, group, (item) => item.meta);
  }
}

function groupSidecars(updates: readonly { filePath: string; meta: SidecarMeta }[]) {
  const byDirectory = new Map<
    string,
    { name: string; meta: SidecarMeta }[]
  >();
  for (const { filePath, meta } of updates) {
    // Keep the service-level read-only fence: MCP/tests can call this without
    // going through the IPC handler's allowed-root checks.
    assertWritable(filePath);
    const dir = path.dirname(filePath);
    const group = byDirectory.get(dir) ?? [];
    group.push({ name: path.basename(filePath), meta });
    byDirectory.set(dir, group);
  }

  return byDirectory;
}

/** Sample defaults are insert-only. Make that decision under the same lock
 * as edits, preserving even a receipt for an intentional clear. */
export async function seedSidecars(
  updates: readonly { filePath: string; meta: SidecarMeta }[],
  check: () => void
): Promise<void> {
  for (const [dir, group] of groupSidecars(updates)) {
    check();
    await withSidecarWriteLock(dir, async () => {
      check();
      const { doc, verify } = await loadPinnedSidecars(dir);
      const next = { ...doc.files };
      const names: string[] = [];
      for (const { name, meta } of group) {
        if (hasEntry(next, name) || doc.collectionCommits?.[commitSlot(name)]) {
          continue;
        }
        names.push(name);
        setEntry(next, name, meta);
      }
      if (!names.length) return;
      await assertOwnership(dir, doc, names);
      await persistEdits(dir, doc, next, names, () => { check(); verify(); });
    });
  }
}

/** Manual review is read-only, including on cancellation. Do not create a
 * .whale directory, take a disk lock, migrate old JSON or discard receipts. */
export async function previewGuideEntry(file: string, identity: string) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const verify = pinAggregate(dir);
  const info = lstatSync(wsdPath(dir), { bigint: true, throwIfNoEntry: false });
  if ((info && (!info.isFile() || info.nlink !== 1n)) ||
      lstatSync(legacySidecarPath(file), { throwIfNoEntry: false })) {
    throw new Error('Unverified guide metadata');
  }
  const current = await loadWsd(dir);
  if (!current && (info || (await legacyPaths(dir)).length)) throw new Error('Unverified legacy metadata');
  const doc: AggregatedSidecar = current ?? { version: SIDECAR_VERSION, files: {} };
  const meta = ownEntry(doc.files, name);
  const recorded = doc.identities?.[name];
  if (doc.version !== SIDECAR_VERSION || (recorded !== undefined && (recorded !== identity || !meta)) ||
      Object.hasOwn(doc.collectionCommits ?? {}, commitSlot(name)) ||
      (hasEntry(doc.files, name) && (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
        Object.entries(meta).some(([key, value]) => key === 'tags'
          ? !Array.isArray(value) || value.some((tag) => typeof tag !== 'string')
          : !['description', 'color', 'created', 'modified'].includes(key) || typeof value !== 'string')))) {
    throw new Error('Guide metadata requires review');
  }
  await assertOwnership(dir, doc, [name]);
  verify();
  return { meta, before: retryBaseline(doc, [name]), verify };
}

/** Take the same entry snapshot used by the publication journal. A legacy
 * entry must be migrated before capturing its baseline, never on replay. */
export async function guideEntry(file: string, check: () => void, replay = false) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  check();
  return withSidecarWriteLock(dir, async () => {
    check();
    const { doc, verify } = await loadPinnedSidecars(dir, replay);
    await assertOwnership(dir, doc, [name]);
    verify();
    const meta = ownEntry(doc.files, name);
    const recorded = doc.identities?.[name];
    return {
      meta, recorded, before: retryBaseline(doc, [name]),
      occupied: hasEntry(doc.files, name) || !!recorded || !!doc.collectionCommits?.[commitSlot(name)],
      verify,
    };
  });
}

/** A matching receipt proves our own destination write, even if the app
 * exited before acknowledging it. No merge or replay over a later edit. */
export async function publishGuideTags(target: string, meta: SidecarMeta, guard: PublicationGuard) {
  const dir = path.dirname(target);
  const name = path.basename(target);
  guard.check();
  await withSidecarWriteLock(dir, async () => {
    guard.check();
    const { doc, verify } = await loadPinnedSidecars(dir, true);
    await assertOwnership(dir, doc, [name]);
    verify();
    const current = ownEntry(doc.files, name);
    const receipt = doc.collectionCommits?.[commitSlot(name)];
    if (current || receipt) {
      if (current && doc.identities?.[name] === guard.identity &&
          receipt === retryReceipt(guard, name, current)) return;
      throw new Error('Sample destination metadata changed: ' + target);
    }
    await verifyOrPrepareRetry(dir, doc, [name], guard);
    await persistEdits(dir, doc, { ...doc.files, [name]: meta }, [name], verify, guard);
  });
  await syncParentDirectory(wsdPath(dir));
}

/** Check the original entry and the published receipt under the source lock.
 * Never nest two directory locks. After unlink, only the old entry can remain. */
export async function retireLinkedGuide(
  source: string, target: string, before: string, tagged: boolean,
  guard: PublicationGuard, unlink: (() => void) | undefined, retainedTarget?: string
): Promise<void> {
  const dir = path.dirname(source);
  const name = path.basename(source);
  const dest = path.dirname(target);
  const destName = path.basename(target);
  guard.check();
  await withSidecarWriteLock(dir, async () => {
    guard.check();
    const { doc, verify } = await loadPinnedSidecars(dir, true);
    await assertOwnership(dir, doc, [name]);
    const verifyTarget = pinAggregate(dest);
    const published = await loadWsd(dest);
    const value = ownEntry(published?.files, destName);
    const original = ownEntry(doc.files, name);
    const receipt = published?.collectionCommits?.[commitSlot(destName)];
    // A manually reviewed target can already have its own tags. Pin them
    // without rewriting that sidecar or minting a receipt for a past write.
    const verified = retainedTarget
      ? !!published && !!value && retryBaseline(published, [destName]) === retainedTarget
      : tagged ? !!value && published?.identities?.[destName] === guard.identity &&
        receipt === retryReceipt(guard, destName, value) : !value && !receipt;
    if (!verified) throw new Error('Sample destination metadata changed: ' + target);
    if (!unlink && !original) return; // Source entry already retired.
    if (retryBaseline(doc, [name]) !== before ||
        ((!retainedTarget || original) && !isDeepStrictEqual(original, value))) {
      throw new Error('Sample source metadata changed: ' + source);
    }
    guard.check();
    verify();
    verifyTarget();
    unlink?.();
    if (!original) return;
    await syncParentDirectory(source);
    const next = { ...doc.files };
    delete next[name];
    await persistEdits(dir, doc, next, [name], () => {
      guard.check();
      verify();
      verifyTarget();
      if (lstatSync(source, { throwIfNoEntry: false })) throw new Error('Sample guide replaced: ' + source);
    });
  });
}

/** Compute each patch against the latest entry, including earlier edits in this batch. */
async function commitDirectory<T extends { name: string }>(
  dir: string,
  group: readonly T[],
  patch: (item: T, stored: SidecarMeta | undefined) => SidecarMeta
): Promise<void> {
  await withSidecarWriteLock(dir, async () => {
    const doc = await loadFilesOrMigrate(dir);
    const names = group.map((item) => item.name);
    await assertOwnership(dir, doc, names);
    const next = { ...doc.files };
    for (const item of group) {
      const stored = ownEntry(next, item.name);
      const merged = mergeSidecarPatch(stored, patch(item, stored));
      if (isSidecarEmpty(merged)) delete next[item.name];
      else setEntry(next, item.name, merged);
    }
    await persistEdits(dir, doc, next, names);
  });
}

/** One atomic write for a directory. An unseen tag survives unless the user
 * added a new member of its exclusive family (e.g. changed the rating). */
export async function editDirectoryTags(
  edits: readonly TagEdit[],
  workflow: ReadonlySet<string>,
  observe?: (filePath: string, tags: string[]) => void
): Promise<string[][]> {
  if (!edits.length) return [];
  const dir = path.dirname(edits[0].filePath);
  const group = edits.map((edit) => {
    assertWritable(edit.filePath);
    if (path.dirname(edit.filePath) !== dir) throw new Error('Expected one tag edit directory');
    return { ...edit, name: path.basename(edit.filePath) };
  });
  const families = tagFamilies(workflow);
  const results: string[][] = [];
  await commitDirectory(dir, group, (edit, stored) => {
    const tags = applyTagDelta(edit, stored, families);
    observe?.(edit.filePath, stored?.tags ?? []);
    results.push(tags);
    return { tags };
  });
  return results;
}

/** Collection snapshots can go stale individually while waiting for the
 * directory lock. Reject those entries without losing healthy siblings, then
 * commit the accepted patches together using the normal sidecar machinery. */
export async function editCollectionDirectoryTags(
  edits: readonly CollectionTagEdit[],
  workflow: ReadonlySet<string>,
  check: (edit: CollectionTagEdit) => Promise<void>,
  beforePublish: (edit: CollectionTagEdit) => void,
  operationId?: string
): Promise<CollectionTagResult[]> {
  if (!edits.length) return [];
  if (operationId !== undefined && !isOperationId(operationId)) throw new Error('Invalid collection operation');
  const dir = path.dirname(edits[0].filePath);
  if (edits.some((edit) => path.dirname(edit.filePath) !== dir)) throw new Error('Expected one directory');
  const families = tagFamilies(workflow);
  const results: CollectionTagResult[] = [];
  let committed = false;
  try {
    await withSidecarWriteLock(dir, async () => {
      const doc = await loadFilesOrMigrate(dir);
      const names = edits.map((edit) => path.basename(edit.filePath));
      const conflicts = await ownershipIssues(dir, doc, names);
      const blocked = new Set(conflicts.flatMap(({ sourceName, targetName }) => [sourceName, targetName]));
      // Multiple hard links leave no unique target for this ownership issue.
      if (blocked.has('')) throw new Error('Sidecar ownership needs review');
      const next = { ...doc.files };
      const accepted = new Set<number>();
      await mapWithConcurrency(edits, 8, async (edit, i) => {
        const { filePath } = edit;
        const name = names[i];
        try {
          const stored = ownEntry(doc.files, name);
          // A moved/deleted original can have no sibling for B1 to find.
          // A fresh index of its replacement cannot transfer the old tags.
          if (!edit.identity || blocked.has(name) || (stored && doc.identities &&
              Object.hasOwn(doc.identities, name) && doc.identities[name] !== edit.identity)) {
            throw new Error('Sidecar ownership needs review: ' + name);
          }
          const tags = applyTagDelta(edit, stored, families);
          const current = stored?.tags ?? [];
          const effective = new Set(edit.isDir ? current : mergeTags(name, current));
          if (effective.size !== edit.tags.length || edit.tags.some((tag) => !effective.has(tag))) {
            throw new Error('The tags changed since indexing. Refresh this collection.');
          }
          const embedded = edit.isDir ? [] : extractTags(name);
          if (embedded.some((tag) => edit.remove.includes(tag))) {
            throw new Error('Cannot remove a tag embedded in the filename');
          }
          for (const member of families) {
            const values = edit.add.filter(member);
            if (values.length > 1 || (values.length && embedded.some((tag) => member(tag) && tag !== values[0]))) {
              throw new Error('Conflicting exclusive tags');
            }
          }
          await check(edit);
          assertWritable(filePath);
          const merged = mergeSidecarPatch(stored, { tags });
          if (isSidecarEmpty(merged)) delete next[name];
          else setEntry(next, name, merged);
          accepted.add(i);
          results[i] = { filePath, tags };
        } catch (error) {
          results[i] = { filePath, error: error instanceof Error ? error.message : String(error) };
        }
      });
      // Bind only the identity supplied by the indexed snapshot. Ordinary
      // persistEdits reads the current file ID, which could adopt a namesake.
      // The temp write/datasync can take long enough for a replacement too.
      // On such a race discard this temp and restage just the safe siblings.
      while (accepted.size) {
        const identities = { ...doc.identities };
        // Build from the original on every restage: a refused path must
        // neither gain a new receipt nor overwrite its previous one.
        const commits = { ...doc.collectionCommits };
        for (const i of accepted) {
          const name = names[i];
          const identity = edits[i].identity!;
          Object.defineProperty(identities, name, {
            value: identity, enumerable: true, configurable: true,
          });
          if (operationId) commits[commitSlot(name)] = commitDigest(operationId, name, identity, ownEntry(next, name));
          else if (doc.collectionCommits) delete commits[commitSlot(name)];
        }
        const restage = new Error('Collection selection changed before publication');
        try {
          await persistWsd(dir, next, identities, commits, () => {
            assertRealMetaPath(dir, wsdPath(dir));
            const initial = accepted.size;
            for (const i of accepted) {
              try {
                beforePublish(edits[i]);
              } catch (error) {
                const stored = ownEntry(doc.files, names[i]);
                if (stored) setEntry(next, names[i], stored);
                else delete next[names[i]];
                accepted.delete(i);
                results[i] = {
                  filePath: edits[i].filePath, error: error instanceof Error ? error.message : String(error),
                };
              }
            }
            if (accepted.size !== initial) throw restage;
          });
          committed = true;
          break;
        } catch (error) {
          if (error !== restage) throw error;
        }
      }
    });
  } catch (error) {
    // A lock-cleanup failure after a successful rename is not a failed edit.
    if (!committed) throw error;
    console.warn('[collection] releasing sidecar lock after commit failed:', error);
  }
  return results;
}

/**
 * Atomically read-modify-write a single file's sidecar fields under the
 * directory lock — the whole-entry sibling of {@link updateFileTags}, used by
 * the MCP server's `whale_write_description` tool. `mutator` receives the
 * current meta (empty object if absent) and returns the next meta; returning
 * an empty meta drops the entry. Everything runs inside the lock so a
 * concurrent tag write to the same file can't be clobbered by a stale
 * read-snapshot (merge-over-wipe).
 */
export async function mutateSidecar(
  filePath: string,
  mutator: (current: SidecarMeta) => SidecarMeta
): Promise<SidecarMeta> {
  assertWritable(filePath);
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  return withSidecarWriteLock(dir, async () => {
    const doc = await loadFilesOrMigrate(dir);
    await assertOwnership(dir, doc, [name]);
    const { files } = doc;
    const before = ownEntry(files, name) ?? {};
    const after = mutator({ ...before });
    const next = { ...files };
    if (isSidecarEmpty(after)) {
      delete next[name];
    } else {
      setEntry(next, name, after);
    }
    await persistEdits(dir, doc, next, [name]);
    return after;
  });
}

/**
 * Atomically read-modify-write a single file's tag array, preserving any
 * existing `color` / `description` / `created` / `modified` fields. The
 * `mutator` receives the current tag list (empty if the file has no sidecar
 * yet) and returns the desired next tag list. Everything runs under the
 * directory lock so a concurrent UI write to another file in the same
 * directory can't be clobbered.
 *
 * The pure-tag helper this exposes — used by the MCP server's
 * `whale_apply_tags` tool, which needs removal/add operations to be merge-safe
 * against the user's interactive writes. The mutator is responsible for
 * smart-tag normalization (see `shared/smart-tags.ts:normalizeSmartTags`); this
 * function does not enforce it, to stay tag-shape-agnostic.
 */
export async function updateFileTags(
  filePath: string,
  mutator: (currentTags: string[]) => string[]
): Promise<{ before: string[]; after: string[] }> {
  assertWritable(filePath);
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  return withSidecarWriteLock(dir, async () => {
    const doc = await loadFilesOrMigrate(dir);
    await assertOwnership(dir, doc, [name]);
    const { files } = doc;
    const before = (ownEntry(files, name)?.tags ?? []).filter(
      (t): t is string => typeof t === 'string'
    );
    const after = mutator(before);
    // Cheap dedupe + type guard, preserving caller order.
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const t of after) {
      if (typeof t === 'string' && !seen.has(t)) {
        seen.add(t);
        deduped.push(t);
      }
    }
    const next = { ...files };
    const existing = ownEntry(files, name);
    if (deduped.length === 0 && (!existing || isSidecarEmpty(existing))) {
      delete next[name];
    } else {
      const merged = {
        ...existing,
        tags: deduped,
      };
      setEntry(next, name, merged);
      // If tags are the only populated field and they're now empty, drop the
      // entry so an untagged file leaves the sparse store sparse.
      if (isSidecarEmpty(merged)) delete next[name];
    }
    await persistEdits(dir, doc, next, [name]);
    return { before, after: deduped };
  });
}

/** Deleting or moving an untagged file can still retire a tag-clear receipt. */
async function forgetClear(dir: string, doc: AggregatedSidecar, name: string): Promise<void> {
  if (doc.collectionCommits && Object.hasOwn(doc.collectionCommits, commitSlot(name))) {
    await persistWsd(dir, doc.files, doc.identities, withoutCommits(doc, [name]));
  }
}

/** Remove a deleted file's entry, including a stray legacy per-file sidecar. */
export async function removeSidecar(filePath: string): Promise<void> {
  // Rewrites wsd.json like every other metadata write, so a read-only
  // location refuses it too.
  assertWritable(filePath);
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  if (!(await hasMetaDir(dir))) return;
  await withSidecarWriteLock(dir, async () => {
    const wsd = await loadWsd(dir);
    if (!wsd?.files || !hasEntry(wsd.files, name)) {
      const legacy = legacySidecarPath(filePath);
      // Only through a real `.whale`: a link there makes this somebody else's
      // `<file>.json` we would be deleting.
      if (!isReservedMetaFile(path.basename(legacy))) {
        assertRealMetaPath(dir, legacy);
        await fsp.rm(legacy, { force: true });
      }
      if (wsd) await forgetClear(dir, wsd, name);
      return;
    }
    await assertOwnership(dir, wsd, [name]);
    const next = { ...wsd.files };
    delete next[name];
    await persistWsd(dir, next, wsd.identities, withoutCommits(wsd, [name]));
  });
}

/** Mutable only while completing one transfer. A failed source cleanup must
 * never replay the already committed destination write. */
export interface TransferProgress {
  meta?: SidecarMeta;
  published?: boolean;
}

// This is a write-ahead record for a single atomic wsd.json replacement.
// Neither this record nor a recovered path authorizes a file operation.
export interface RetryAttempt {
  before: string;
  /** Only set once the synced temp is eligible for publication. */
  staged?: { temp: string; identity: string };
}

export class RetryNeedsReview extends Error {}

export interface RetryGuard {
  id: string;
  identity: string;
  attempt?: RetryAttempt;
  prepare: (attempt: RetryAttempt) => Promise<void>;
  abort: () => void;
  check: () => void;
  checkSource: (recordedId?: string) => void;
  checkpoint: () => Promise<void>;
  workflow: string[];
  stamp?: { edit: TagEdit; workflow: string[]; previousTags?: string[] };
}

export type PublicationGuard = Pick<RetryGuard, 'id' | 'identity' | 'attempt' | 'prepare' | 'abort' | 'check'>;

function retryBaseline(doc: AggregatedSidecar, names: string[]): string {
  const entries = names.map((name) => [
    name, ownEntry(doc.files, name), doc.identities?.[name], doc.collectionCommits?.[commitSlot(name)],
  ]);
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

function retryReceipt(retry: PublicationGuard, name: string, value: SidecarMeta): string {
  return commitDigest('retry/' + retry.id, name, retry.identity, value);
}

function stagedIdentity(dir: string, temp: string): string | undefined {
  const file = path.join(dir, META_DIR, temp);
  assertRealMetaPath(dir, file);
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1n ? identityFromStat(stat) : undefined;
}

/** Under the destination lock, distinguish a lost acknowledgement from a
 * crashed writer that still owns an unpublished temp. A missing receipt is
 * not proof of failure: a later user edit invalidates the original receipt. */
async function verifyOrPrepareRetry(dir: string, doc: AggregatedSidecar, names: string[], retry: PublicationGuard): Promise<boolean> {
  const name = names[names.length - 1];
  const value = ownEntry(doc.files, name);
  if (value && doc.identities?.[name] === retry.identity &&
      doc.collectionCommits?.[commitSlot(name)] === retryReceipt(retry, name, value)) return true;
  const prior = retry.attempt;
  const before = retryBaseline(doc, names);
  if (prior && (prior.before !== before ||
      (prior.staged && stagedIdentity(dir, prior.staged.temp) !== prior.staged.identity))) {
    throw new RetryNeedsReview('Previous metadata write cannot be safely repeated');
  }
  // Even creating or flushing the temp may fail. Remember the observed entry
  // first so a later retry cannot undo an intervening tag removal.
  if (!prior) await retry.prepare({ before });
  return false;
}

// External editors need not honor wsd.lock. Recheck the exact aggregate we
// read after the queue save and during Windows rename backoff.
function pinAggregate(dir: string) {
  const file = wsdPath(dir);
  const revision = () => {
    assertRealMetaPath(dir, file);
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    return stat && [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs, stat.size].join('/');
  };
  const expected = revision();
  return () => {
    if (revision() !== expected) throw new RetryNeedsReview('Sidecar changed during write');
  };
}

async function readTransferDestination(dir: string, retry?: RetryGuard) {
  if (!retry) return { doc: await loadFilesOrMigrate(dir), verify: undefined };
  return loadPinnedSidecars(dir, !!retry.attempt);
}

async function loadPinnedSidecars(dir: string, interrupted = false) {
  const verify = pinAggregate(dir);
  const existing = await loadWsd(dir);
  verify();
  if (existing) return { doc: existing, verify };
  // Do not migrate legacy data over an interrupted write before verification.
  if (interrupted && (await legacyPaths(dir)).length) {
    throw new RetryNeedsReview('Unexpected legacy metadata during recovery');
  }
  const files = interrupted ? {} : await migrateLegacySidecars(dir);
  return { doc: { version: SIDECAR_VERSION, files } as AggregatedSidecar, verify: pinAggregate(dir) };
}

/** The same receipt slot as a collection edit, with a distinct operation
 * namespace. All later explicit edits already invalidate this slot. */
function prepareRetry(dir: string, doc: AggregatedSidecar, names: string[], retry: PublicationGuard) {
  const baseline = retryBaseline(doc, names);
  let staged: RetryAttempt['staged'];
  const check = () => {
    retry.check();
    if (!staged || stagedIdentity(dir, staged.temp) !== staged.identity) {
      throw new RetryNeedsReview('Staged metadata changed');
    }
  };
  const prepare = async (file: string) => {
    retry.check();
    const temp = path.basename(file);
    const identity = stagedIdentity(dir, temp);
    if (!identity) throw new Error('Cannot identify staged metadata');
    await syncParentDirectory(file);
    await syncParentDirectory(path.dirname(file));
    staged = { temp, identity };
    await retry.prepare({ before: baseline, staged });
    return () => {
      // A rejected rename can have reached disk (e.g. a lost network reply).
      // Only mark it unpublished if the exact staged object still exists.
      try {
        if (stagedIdentity(dir, temp) === identity) retry.abort();
      } catch (error) {
        console.warn('[metadata] cannot verify interrupted staging file', error);
      }
    };
  };
  return { prepare, check };
}

function transferValue(meta: SidecarMeta, current: SidecarMeta | undefined, retry?: RetryGuard) {
  return retry && current ? mergeOwnership(meta, current, retry.workflow) : meta;
}

async function publishTransfer(
  destPath: string, meta: SidecarMeta | undefined, progress: TransferProgress, retry?: RetryGuard
): Promise<void> {
  const dir = path.dirname(destPath);
  const name = path.basename(destPath);
  await withSidecarWriteLock(dir, async () => {
    retry?.check();
    const { doc, verify } = await readTransferDestination(dir, retry);
    await assertOwnership(dir, doc, [name]);
    verify?.();
    if (!retry || !(await verifyOrPrepareRetry(dir, doc, [name], retry))) {
      verify?.();
      retry?.check();
      const current = ownEntry(doc.files, name);
      let value: SidecarMeta;
      if (meta) {
        value = transferValue(meta, current, retry);
      } else {
        const stamp = retry?.stamp;
        if (!stamp) throw new Error('Missing pending tag addition');
        // Only replace an exclusive value if we actually observed it during
        // the failed edit. An unreadable original gives us no such authority.
        const tags = applyTagDelta(stamp.edit, current, tagFamilies(new Set(stamp.workflow)));
        const observed = stamp.previousTags;
        if (observed && JSON.stringify(observed) !== JSON.stringify(current?.tags ?? [])) {
          if (stamp.edit.add.every((tag) => current?.tags?.includes(tag))) return;
          throw new RetryNeedsReview('Tags changed after the failed edit');
        }
        value = observed ? { ...current, tags }
          : mergeOwnership({ tags: stamp.edit.add }, current ?? {}, stamp.workflow);
        if (!stamp.edit.add.every((tag) => value.tags?.includes(tag))) {
          throw new RetryNeedsReview('Existing tag conflicts with pending edit');
        }
        if (JSON.stringify(value.tags) === JSON.stringify(current?.tags)) return;
      }
      await persistEdits(dir, doc, { ...doc.files, [name]: value }, [name], verify, retry);
    }
    if (retry) await syncParentDirectory(wsdPath(dir));
    if (progress.meta) progress.published = true;
  });
}

export function retryTagStamp(filePath: string, guard: RetryGuard): Promise<void> {
  return publishTransfer(filePath, undefined, {}, guard);
}

/**
 * Moves a file's sidecar to follow a rename/move. No-op if the file had none.
 * A same-directory rename is one locked read-modify-write; a cross-directory
 * move publishes the destination first, then conditionally drops the source
 * under its own lock. Never hold two directory locks at once.
 */
export async function moveSidecar(
  oldPath: string,
  newPath: string,
  progress: TransferProgress = {},
  retry?: RetryGuard
): Promise<void> {
  const oldDir = path.dirname(oldPath);
  const newDir = path.dirname(newPath);
  const oldName = path.basename(oldPath);
  const newName = path.basename(newPath);

  if (!progress.meta && !(await hasMetaDir(oldDir))) {
    if (retry?.attempt) throw new RetryNeedsReview('Missing interrupted rename metadata');
    return;
  }
  if (oldDir === newDir) {
    await withSidecarWriteLock(oldDir, async () => {
      retry?.check();
      // loadFilesOrMigrate, not loadWsd: a directory that still has legacy
      // per-file sidecars must get migrated first, otherwise the rename lands
      // on an empty map and the metadata is silently left behind.
      const { doc, verify } = await readTransferDestination(oldDir, retry);
      const { files } = doc;
      if (hasEntry(files, oldName)) {
        retry?.checkSource(doc.identities?.[oldName]);
        await assertOwnership(oldDir, doc, [oldName, newName], newName);
      }
      verify?.();
      if (retry && await verifyOrPrepareRetry(oldDir, doc, [oldName, newName], retry)) {
        await syncParentDirectory(wsdPath(oldDir));
        return;
      }
      verify?.();
      retry?.check();
      if (!hasEntry(files, oldName)) return forgetClear(oldDir, doc, oldName);
      const meta = ownEntry(files, oldName) as SidecarMeta;
      const next = { ...files };
      delete next[oldName];
      setEntry(next, newName, transferValue(meta, ownEntry(files, newName), retry));
      await persistEdits(oldDir, doc, next, [oldName, newName], verify, retry);
      if (retry) await syncParentDirectory(wsdPath(oldDir));
    });
    return;
  }

  // Cross-directory: write the destination FIRST, then drop the source entry.
  // The old order deleted the source before the destination write, so a failed
  // destination write (corrupt wsd, EACCES, ENOSPC) lost the tags for good.
  // This order duplicates metadata on failure instead of losing it — merge
  // over wipe.
  const meta = progress.meta ?? await withSidecarWriteLock(oldDir, async () => {
    retry?.check();
    const doc = await loadFilesOrMigrate(oldDir);
    retry?.checkSource(doc.identities?.[oldName]);
    await assertOwnership(oldDir, doc, [oldName]);
    const entry = ownEntry(doc.files, oldName);
    if (!entry) await forgetClear(oldDir, doc, oldName);
    return entry ?? null;
  });
  if (!meta) return;

  progress.meta = meta;
  if (!progress.published) {
    await publishTransfer(newPath, meta, progress, retry);
    await retry?.checkpoint();
  }

  // Destination is durable — now remove the stale source entry. Guard on the
  // entry still matching what we lifted: if the name was re-created and
  // re-tagged in between, keep the newer entry (never delete fresh data).
  await withSidecarWriteLock(oldDir, async () => {
    retry?.check();
    const verifySource = retry && pinAggregate(oldDir);
    const doc = await loadFilesOrMigrate(oldDir);
    const { files } = doc;
    await assertOwnership(oldDir, doc, [oldName]);
    const current = ownEntry(files, oldName);
    if (!current || JSON.stringify(current) !== JSON.stringify(meta)) return;
    retry?.checkSource(doc.identities?.[oldName]);
    const verifyTarget = retry && pinAggregate(newDir);
    if (retry) {
      // A checkpoint alone cannot prove the destination survived a power
      // loss. A newer edit on the same file is fine, but never erase the
      // last source copy when the destination evidence has disappeared.
      const published = await loadWsd(newDir);
      if (!published || published.identities?.[newName] !== retry.identity ||
          !hasEntry(published.files, newName)) {
        throw new RetryNeedsReview('Missing destination metadata before source cleanup');
      }
      await assertOwnership(newDir, published, [newName]);
    }
    const next = { ...files };
    delete next[oldName];
    await persistWsd(oldDir, next, doc.identities, withoutCommits(doc, [oldName]), retry && (() => {
      retry.check();
      verifySource?.();
      verifyTarget?.();
    }));
    if (retry) await syncParentDirectory(wsdPath(oldDir));
  });
}

/** Snapshot a copy source once per directory. A read-only or external
 * source must never be migrated or locked on disk by the copy. */
export function readCopySource(dir: string, names: string[]): Promise<Map<string, SidecarMeta>> {
  return withLock(dir, async () => {
    const doc = await loadWsd(dir);
    if (doc) await assertOwnership(dir, doc, names);
    const files = doc?.files ?? (await readLegacySidecars(dir)).files;
    const found = new Map<string, SidecarMeta>();
    for (const name of names) {
      const meta = ownEntry(files, name);
      if (meta) found.set(name, meta);
    }
    return found;
  });
}

/** Copies a file's sidecar alongside a file copy. No-op if the source had none. */
export async function copySidecar(
  sourcePath: string,
  destPath: string,
  progress: TransferProgress = {},
  retry?: RetryGuard
): Promise<void> {
  const srcDir = path.dirname(sourcePath);
  const srcName = path.basename(sourcePath);
  if (progress.published && !retry?.attempt) return;
  const meta = progress.meta ?? (await readCopySource(srcDir, [srcName])).get(srcName);
  retry?.check();
  progress.meta = meta;
  // A failed board drop may also have a pending stage. Apply it to the
  // incoming snapshot first so a newer choice at the destination wins.
  const stamp = retry?.stamp;
  const incoming = stamp ? {
    ...meta,
    tags: applyTagDelta(stamp.edit, meta, tagFamilies(new Set(stamp.workflow))),
  } : meta;
  if (incoming) await publishTransfer(destPath, incoming, progress, retry);
}
