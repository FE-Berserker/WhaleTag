import { createHash } from 'node:crypto';
import { constants, lstatSync, promises as fs, realpathSync, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import {
  assertLexicallyWithinAllowedRoot, assertNotLocationRoot, assertWithinAllowedRoot, assertWritable,
  containsProtectedDir,
} from '../allowed-roots';
import type { MoveCopyCheck } from '../../shared/ipc-types';
import { syncDirectory, syncParentDirectory } from '../atomic-write';
import { hasMetaDirSegment } from '../meta-dir';
import { foldPath, isSameOrDescendantPath } from '../path-fold';
import { identityFromStat } from '../sidecar-identity';
import { namedStreamDigest } from './move-file-streams';

type Kind = 'file' | 'directory' | 'link';
interface SourceItem {
  relative: string;
  kind: Kind;
  original: string;
  content?: string;
  streamHash?: string;
  copy?: string;
}

interface CopiedItem extends SourceItem {
  copy: string;
}

/** Exists before the first destination entry. This is evidence about the
 * source only. Even a perfect byte match cannot establish target ownership. */
export interface MovePlan {
  targetParent: string;
  items: SourceItem[];
}

export interface MoveManifest {
  targetParent: string;
  items: CopiedItem[];
}

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid cross-volume cleanup manifest');
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

/** No path in a saved manifest is resolved on startup. Require a single
 * parent-first tree. Only the two operation roots are absolute paths. */
export function parseMoveManifest(value: unknown): MoveManifest;
export function parseMoveManifest(value: unknown, plan: true): MovePlan;
export function parseMoveManifest(value: unknown, plan = false): MovePlan | MoveManifest {
  valid(value && typeof value === 'object' && 'targetParent' in value && digest(value.targetParent) &&
    'items' in value && Array.isArray(value.items) && value.items.length > 0);
  const kinds = new Map<string, Kind>();
  const items: SourceItem[] = [];
  for (const item of value.items as unknown[]) {
    valid(item && typeof item === 'object' && !Array.isArray(item));
    const { relative, kind, original, copy, content, streamHash } = item as Record<string, unknown>;
    valid(typeof relative === 'string' && !kinds.has(foldPath(relative)));
    valid(kind === 'directory' || kind === 'file' || kind === 'link');
    valid(digest(original) && (plan ? copy === undefined : digest(copy)));
    valid(kind === 'directory' ? content === undefined : digest(content));
    if (!items.length) valid(relative === '' && kind !== 'link');
    else {
      const names = relative.split(path.sep);
      for (const name of names) {
        valid(name && name !== '.' && name !== '..' && !/[\\/:\0]/.test(name));
        if (process.platform === 'win32') {
          valid(!/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name));
        }
      }
      names.pop();
      valid(kinds.get(foldPath(names.join(path.sep))) === 'directory');
    }
    kinds.set(foldPath(relative), kind);
    const entry: SourceItem = { relative, kind, original };
    if (digest(content)) entry.content = content;
    if (streamHash !== undefined) {
      valid(!plan && kind === 'file' && digest(streamHash));
      entry.streamHash = streamHash;
    }
    if (digest(copy)) entry.copy = copy;
    items.push(entry);
  }
  return { targetParent: value.targetParent, items };
}

class MoveChanged extends Error {}

function changed(file: string): never {
  throw new MoveChanged('File or folder changed during cross-volume move: ' + file);
}

function kindOf(stat: BigIntStats, file: string): Kind {
  if (!stat.ino) changed(file);
  if (stat.isDirectory()) return 'directory';
  if (stat.isFile()) return 'file';
  if (stat.isSymbolicLink()) return 'link';
  return changed(file);
}

// Removing children necessarily changes the source directory's size,
// timestamps and link count. Its identity, mode and membership still matter.
function stamp(stat: BigIntStats, source: boolean): string {
  const values = [stat.dev, stat.ino, stat.birthtimeNs, stat.mode];
  if (!source || !stat.isDirectory()) values.push(stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs);
  return createHash('sha256').update(values.join('/')).digest('hex');
}

function inspect(file: string, item: SourceItem, source: boolean, allowMissing = false): boolean {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat && allowMissing) return false;
  if (!stat || kindOf(stat, file) !== item.kind ||
      stamp(stat, source) !== (source ? item.original : item.copy)) changed(file);
  return true;
}

function checkEntry(file: string): void {
  assertWithinAllowedRoot(file);
  assertNotLocationRoot(file);
  assertWritable(file);
}

// Check both roots before touching any descendant. A directory redirected
// to another allowed location is not an acceptable replacement either.
function parentIdentity(file: string): string {
  const parent = path.dirname(file);
  assertWithinAllowedRoot(parent);
  assertWritable(parent);
  if (foldPath(realpathSync.native(parent)) !== foldPath(path.resolve(parent))) changed(parent);
  const stat = lstatSync(parent, { bigint: true });
  const id = stat.isDirectory() && identityFromStat(stat);
  if (!id) changed(parent);
  return id;
}

export function checkMoveRoots(source: string, target: string, sourceParent?: string, targetParent?: string): void {
  for (const file of [source, target]) {
    assertLexicallyWithinAllowedRoot(file);
    if (hasMetaDirSegment(file) || containsProtectedDir(file)) changed(file);
  }
  if (isSameOrDescendantPath(source, target) || isSameOrDescendantPath(target, source)) changed(target);
  for (const file of [source, target]) {
    const expected = file === source ? sourceParent : targetParent;
    const identity = parentIdentity(file);
    if (expected && identity !== expected) changed(file);
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) changed(file);
    checkEntry(file);
  }
}

/** Bind reads to the verified object and compare against the original
 * digest even when both files now contain the same new bytes. */
async function hashEntry(
  file: string, item: SourceItem, source: boolean, buffer: Buffer, flushCopy = false, prefix?: bigint
): Promise<string> {
  const hash = createHash('sha256');
  if (item.kind === 'link') {
    hash.update(await fs.readlink(file, { encoding: 'buffer' }));
  } else {
    // Windows requires write access for FlushFileBuffers. Never truncate,
    // create or replace a destination when reopening it for verification.
    const handle = await fs.open(file, flushCopy && process.platform === 'win32' ? 'r+' : 'r');
    try {
      const before = await handle.stat({ bigint: true });
      const expected = source ? item.original : item.copy;
      if (!before.isFile() || stamp(before, source) !== expected) changed(file);
      if (flushCopy) await handle.sync();
      const wanted = prefix ?? before.size;
      let total = 0n;
      while (total < wanted) {
        const length = Math.min(buffer.length, Number(wanted - total));
        const { bytesRead } = await handle.read(buffer, 0, length, null);
        if (!bytesRead) changed(file);
        hash.update(buffer.subarray(0, bytesRead));
        total += BigInt(bytesRead);
      }
      if (stamp(await handle.stat({ bigint: true }), source) !== expected) changed(file);
    } finally {
      await handle.close();
    }
  }
  if (item.streamHash) {
    const check = () => {
      checkParent(file);
      checkEntry(file);
      inspect(file, item, source);
    };
    if (await namedStreamDigest(file, check) !== item.streamHash) changed(file);
  }
  inspect(file, item, source);
  return hash.digest('hex');
}

function requireAbsent(file: string): void {
  if (lstatSync(file, { throwIfNoEntry: false })) changed(file);
}

function checkParent(file: string): void {
  const parent = path.dirname(file);
  if (foldPath(realpathSync.native(parent)) !== foldPath(path.resolve(parent))) changed(parent);
}

/** Snapshot source contents before creating anything. A walk, a hash or
 * the first journal write may all fail without leaving a partial copy. */
export async function planMove(source: string, target: string, sourceParent: string): Promise<MovePlan> {
  checkMoveRoots(source, target, sourceParent);
  requireAbsent(target);
  const targetParent = parentIdentity(target);
  const items: SourceItem[] = [];
  const buffer = Buffer.allocUnsafe(256 * 1024);
  async function visit(relative: string) {
    checkMoveRoots(source, target, sourceParent, targetParent);
    const from = path.join(source, relative);
    checkParent(from);
    const stat = lstatSync(from, { bigint: true });
    const kind = kindOf(stat, from);
    if (kind !== 'link') checkEntry(from);
    const item: SourceItem = { relative, kind, original: stamp(stat, true) };
    items.push(item);
    if (kind === 'directory') {
      for (const name of await fs.readdir(from)) await visit(path.join(relative, name));
      inspect(from, item, true);
    } else item.content = await hashEntry(from, item, true, buffer);
  }
  await visit('');
  requireAbsent(target);
  return parseMoveManifest({ targetParent, items }, true);
}

function checkChildren(dir: string, relative: string, names: string[], expected: Set<string>): void {
  for (const name of names) if (!expected.has(path.join(relative, name))) changed(dir);
}

/** The last file to receive bytes is held open from exclusive creation
 * until its final byte. All other entries already have their final stamps.
 * The one changing file must retain its device, file ID, birth time, mode
 * and single link. Its final size and content are checked against source. */
export interface MoveOwnership {
  file: string;
  stamps: string[];
  streamHash?: string;
}

const emptyHash = createHash('sha256').digest('hex');

function finalFile(plan: MovePlan): SourceItem | undefined {
  let empty: SourceItem | undefined;
  for (let i = plan.items.length - 1; i >= 0; i--) {
    const item = plan.items[i];
    if (item.kind !== 'file') continue;
    if (item.content !== emptyHash) return item;
    empty ??= item;
  }
  return empty;
}

export function parseMoveOwnership(value: unknown, plan: MovePlan): MoveOwnership {
  valid(value && typeof value === 'object' && 'file' in value && typeof value.file === 'string' &&
    value.file === finalFile(plan)?.relative && 'stamps' in value && Array.isArray(value.stamps) &&
    value.stamps.length === plan.items.length && value.stamps.every(digest));
  const streamHash = 'streamHash' in value ? value.streamHash : undefined;
  valid(streamHash === undefined || digest(streamHash));
  return { file: value.file, stamps: value.stamps as string[], streamHash };
}

function writingStamp(stat: BigIntStats, file: string): string {
  if (!stat.isFile() || !stat.ino || stat.nlink !== 1n || stat.birthtimeNs <= 0n) changed(file);
  return createHash('sha256').update([stat.dev, stat.ino, stat.birthtimeNs, stat.mode, stat.nlink].join('/')).digest('hex');
}

function checkCopyPaths(
  source: string, target: string, sourceParent: string, targetParent: string,
  item: SourceItem, made: Map<string, CopiedItem>
) {
  const { relative, kind } = item;
  const from = path.join(source, relative);
  const to = path.join(target, relative);
  checkMoveRoots(source, target, sourceParent, targetParent);
  checkParent(from);
  checkParent(to);
  if (relative) {
    const dir = path.dirname(relative);
    const parent = made.get(dir === '.' ? '' : dir);
    if (!parent || parent.kind !== 'directory') changed(to);
    inspect(path.dirname(from), parent, true);
    if (stamp(lstatSync(path.dirname(to), { bigint: true }), true) !== parent.copy) changed(to);
  }
  inspect(from, item, true);
  requireAbsent(to);
  if (kind !== 'link') {
    checkEntry(from);
    checkEntry(to);
  }
  return { from, to };
}

async function appendPayload(
  from: string, to: string, item: SourceItem, output: FileHandle,
  expected: string, guard: () => void
): Promise<string> {
  const input = await fs.open(from, 'r');
  try {
    const source = await input.stat({ bigint: true });
    if (!source.isFile() || stamp(source, true) !== item.original) changed(from);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const hash = createHash('sha256');
    let written = 0n;
    while (written < source.size) {
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, Number(source.size - written)), null);
      if (!bytesRead) changed(from);
      hash.update(buffer.subarray(0, bytesRead));
      let offset = 0;
      while (offset < bytesRead) {
        guard();
        const stat = lstatSync(to, { bigint: true });
        if (writingStamp(stat, to) !== expected || stat.size !== written) changed(to);
        const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null);
        if (!bytesWritten) throw new Error('Short write during cross-volume move');
        offset += bytesWritten;
        written += BigInt(bytesWritten);
      }
    }
    if (hash.digest('hex') !== item.content || stamp(await input.stat({ bigint: true }), true) !== item.original) {
      changed(from);
    }
    const final = await output.stat({ bigint: true });
    if (writingStamp(final, to) !== expected || final.size !== written) changed(to);
    return stamp(final, false);
  } finally {
    await input.close();
  }
}

/** Keep the native exclusive copy for all but the final payload. Only
 * one extra journal commit is needed, regardless of the number of files. */
export async function copyAcrossVolumes(
  source: string, target: string, sourceParent: string, plan: MovePlan,
  checkpoint: (proof: MoveOwnership) => Promise<void>
): Promise<MoveManifest> {
  const { targetParent } = plan;
  const last = finalFile(plan);
  const made = new Map<string, CopiedItem>();
  for (const item of plan.items) {
    if (item === last) continue;
    const { relative, kind } = item;
    const { from, to } = checkCopyPaths(source, target, sourceParent, targetParent, item, made);
    if (kind === 'directory') {
      await fs.mkdir(to, { mode: lstatSync(from).mode });
    } else if (kind === 'link') {
      const text = await fs.readlink(from, { encoding: 'buffer' });
      if (createHash('sha256').update(text).digest('hex') !== item.content) changed(from);
      await fs.symlink(text, to);
    } else {
      await fs.cp(from, to, { mode: constants.COPYFILE_EXCL, force: false, errorOnExist: true });
    }
    const copy = lstatSync(to, { bigint: true });
    if (kindOf(copy, to) !== kind) changed(to);
    made.set(relative, { ...item, copy: stamp(copy, kind === 'directory') });
  }

  function sealDirectories() {
    for (const item of made.values()) {
      if (item.kind !== 'directory') continue;
      const file = path.join(target, item.relative);
      checkParent(file);
      const stat = lstatSync(file, { bigint: true });
      if (stamp(stat, true) !== item.copy) changed(file);
      item.copy = stamp(stat, false);
    }
  }
  if (last) {
    const { from, to } = checkCopyPaths(source, target, sourceParent, targetParent, last, made);
    // Append-only + exclusive creation. Never reopen a name for writing
    // after a crash, and never truncate or overwrite another writer's data.
    const output = await fs.open(to, 'ax', lstatSync(from).mode & 0o777);
    let identity: string;
    try {
      const created = await output.stat({ bigint: true });
      identity = writingStamp(created, to);
      const guard = () => {
        checkMoveRoots(source, target, sourceParent, targetParent);
        checkParent(from);
        checkParent(to);
        checkEntry(from);
        checkEntry(to);
        inspect(from, last, true);
        if (writingStamp(lstatSync(to, { bigint: true }), to) !== identity) changed(to);
      };
      guard();
      if (created.size !== 0n) changed(to);
      const streamHash = await namedStreamDigest(from, guard, to);
      guard();
      const reserved = await output.stat({ bigint: true });
      if (reserved.size !== 0n) changed(to);
      const initial = stamp(reserved, false);
      sealDirectories();
      const stamps = plan.items.map((item) => {
        if (item === last) return identity;
        const prior = made.get(item.relative);
        if (!prior) changed(item.relative);
        return prior.copy;
      });
      await checkpoint({ file: last.relative, stamps, streamHash });
      guard();
      if (stamp(lstatSync(to, { bigint: true }), false) !== initial) changed(to);
      const copy = await appendPayload(from, to, last, output, identity, guard);
      made.set(last.relative, { ...last, copy, streamHash });
    } finally {
      await output.close();
    }
    // Windows may update the last-write timestamp when closing the writer.
    const closed = lstatSync(to, { bigint: true });
    const entry = made.get(last.relative);
    if (!entry || writingStamp(closed, to) !== identity) changed(to);
    entry.copy = stamp(closed, false);
  } else sealDirectories();
  const items = plan.items.map(({ relative }) => {
    const item = made.get(relative);
    if (!item) changed(relative);
    return item;
  });
  return { targetParent, items };
}

/** Return a cleanup candidate only after matching the durable ownership
 * proof AND both complete trees. A legacy source-only plan cannot qualify. */
export async function inspectMovePlan(
  source: string, target: string, sourceParent: string, plan: MovePlan,
  ownership?: MoveOwnership, targetId?: string
): Promise<Exclude<MoveCopyCheck, 'checking' | 'owned'> | MoveManifest> {
  const { targetParent, items } = plan;
  try {
    const names = new Set(items.map(({ relative }) => relative));
    const observed: CopiedItem[] = [];
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let missing = false;
    let partial = false;
    for (const [index, planned] of items.entries()) {
      const { relative, kind } = planned;
      const item = ownership?.file === relative ? { ...planned, streamHash: ownership.streamHash } : planned;
      const from = path.join(source, relative);
      const to = path.join(target, relative);
      checkMoveRoots(source, target, sourceParent, targetParent);
      checkParent(from);
      inspect(from, item, true);
      if (kind !== 'link') checkEntry(from);
      if (kind === 'directory') checkChildren(from, relative, await fs.readdir(from), names);
      else if (await hashEntry(from, item, true, buffer) !== item.content) changed(from);
      if (missing) continue;
      const dir = path.dirname(to);
      if (!lstatSync(dir, { throwIfNoEntry: false })) {
        partial = true;
        continue;
      }
      checkParent(to);
      const stat = lstatSync(to, { bigint: true, throwIfNoEntry: false });
      if (!stat) {
        missing = relative === '';
        partial = true;
        continue;
      }
      if (kindOf(stat, to) !== kind) changed(to);
      if (kind !== 'link') checkEntry(to);
      const entry = { ...item, copy: stamp(stat, false) };
      if (ownership) {
        if (!relative && (!targetId || identityFromStat(stat) !== targetId)) changed(to);
        const actual = relative === ownership.file ? writingStamp(stat, to) : entry.copy;
        if (actual !== ownership.stamps[index]) changed(to);
      }
      observed.push(entry);
      if (kind === 'directory') checkChildren(to, relative, await fs.readdir(to), names);
      else {
        const hash = await hashEntry(to, entry, false, buffer);
        if (kind === 'file' && stat.size < lstatSync(from, { bigint: true }).size) {
          // A smaller unrelated file is a conflict, not a resumable prefix.
          if (await hashEntry(from, item, true, buffer, false, stat.size) !== hash) changed(to);
          partial = true;
        } else if (hash !== item.content) changed(to);
      }
    }
    // A file at the start of a large tree could change while the last
    // digest is being read. Never report a complete match in that case.
    if (!partial) {
      for (const item of observed) {
        checkMoveRoots(source, target, sourceParent, targetParent);
        const from = path.join(source, item.relative);
        const to = path.join(target, item.relative);
        checkParent(from);
        checkParent(to);
        inspect(from, item, true);
        inspect(to, item, false);
        if (item.kind === 'directory') {
          checkChildren(from, item.relative, await fs.readdir(from), names);
        }
      }
    }
    checkMoveRoots(source, target, sourceParent, targetParent);
    if (missing) return 'missing';
    if (partial) return 'incomplete';
    return ownership ? { targetParent, items: observed } : 'matching';
  } catch (error) {
    return error instanceof MoveChanged || (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'changed' : 'unavailable';
  }
}

/** The immutable tree is the journal. A crash can happen between any
 * unlink and the next write, so only an absent suffix in reverse cleanup
 * order counts as complete. Never use the live directory as a delete list. */
export async function cleanVerifiedMove(
  source: string, target: string, sourceParent: string, manifest: MoveManifest
): Promise<void> {
  const { items, targetParent } = manifest;
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const byName = new Map(items.map((item) => [item.relative, item]));
  const childCounts = new Map<string, number>();
  for (const { relative } of items) {
    if (!relative) continue;
    const parent = path.dirname(relative);
    const key = parent === '.' ? '' : parent;
    childCounts.set(key, (childCounts.get(key) ?? 0) + 1);
  }
  const checkRoots = () => checkMoveRoots(source, target, sourceParent, targetParent);
  function guard(item: CopiedItem, from: string, to: string, missing = false) {
    checkRoots();
    // Walk down from a pinned non-link parent before using any nested path.
    let relative = '';
    for (const part of item.relative.split(path.sep).slice(0, -1)) {
      relative = path.join(relative, part);
      const parent = byName.get(relative);
      if (!parent || parent.kind !== 'directory') changed(relative);
      inspect(path.join(source, relative), parent, true, missing);
      inspect(path.join(target, relative), parent, false);
    }
    inspect(to, item, false);
    const present = inspect(from, item, true, missing);
    // A link is a leaf. Never open its referent or use it as a parent.
    if (item.kind !== 'link') {
      checkEntry(from);
      checkEntry(to);
    }
    return present;
  }
  async function verifyContent(item: CopiedItem, from: string, to: string, present: boolean, flush = false) {
    if (item.kind === 'directory') {
      for (const dir of present ? [from, to] : [to]) {
        const children = await fs.readdir(dir);
        if (dir === to && children.length !== (childCounts.get(item.relative) ?? 0)) changed(dir);
        for (const name of children) {
          if (!byName.has(path.join(item.relative, name))) changed(dir);
        }
      }
    } else {
      if (await hashEntry(to, item, false, buffer, flush) !== item.content) changed(to);
      if (present && await hashEntry(from, item, true, buffer) !== item.content) changed(from);
    }
  }

  // First validate *all* surviving originals and *all* destinations. A
  // conflict anywhere stops the pass before the first destructive operation.
  let remaining = 0;
  for (const item of items) {
    const from = path.join(source, item.relative);
    const to = path.join(target, item.relative);
    const present = guard(item, from, to, true);
    if (present) {
      if (items[remaining] !== item) changed(from);
      remaining++;
    }
    await verifyContent(item, from, to, present, true);
    if (item.kind === 'directory') await syncDirectory(to);
  }
  await syncParentDirectory(target);
  for (let index = remaining - 1; index >= 0; index--) {
    const item = items[index];
    const from = path.join(source, item.relative);
    const to = path.join(target, item.relative);
    guard(item, from, to);
    await verifyContent(item, from, to, true);
    // Nothing asynchronous between the last identity check and unlink.
    guard(item, from, to);
    if (item.kind === 'directory') await fs.rmdir(from);
    else await fs.unlink(from);
  }
  checkRoots();
  inspect(target, items[0], false);
  if (lstatSync(source, { throwIfNoEntry: false })) changed(source);
}
