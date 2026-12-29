import { constants, promises as fs, lstatSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import type {
  CollectionProof, CollectionReview, CollectionTagEdit, CollectionTagResult, CollectionVerificationResult,
} from '../shared/ipc-types';
import { isFileIdentity, isOperationId } from '../shared/collection-receipts';
import {
  assertLexicallyWithinAllowedRoot, assertNotLocationRoot, assertWithinAllowedRoot,
  assertWritable, checkLocationRoot, getRawAllowedRoots, isNetworkOrDevicePath,
} from './allowed-roots';
import { mapWithConcurrency } from './concurrency';
import { syncIndexAfterWrite } from './index-write-sync';
import { request } from './index-worker-host';
import { buildCollectionReport } from './indexer';
import { localVolume } from './local-volume';
import { assertRealMetaPath, hasMetaDirSegment } from './meta-dir';
import { foldPath, isSameOrDescendantPath } from './path-fold';
import { editCollectionDirectoryTags, readCollectionCommits } from './sidecar';
import { identityFromStat, isSafeSidecarName } from './sidecar-identity';
import { shareDescriptorPath, shareRoleOf } from './win-share/board';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function writableRoot(root: string): Promise<bigint> {
  if (typeof root !== 'string' || !path.isAbsolute(root) || isNetworkOrDevicePath(root) ||
      !getRawAllowedRoots().includes(root) || hasMetaDirSegment(root)) {
    throw new Error('Refused: expected a registered local location');
  }
  assertLexicallyWithinAllowedRoot(root);
  if (!(await localVolume(root)) || !(await checkLocationRoot(root)) ||
      foldPath(await fs.realpath(root)) !== foldPath(path.resolve(root))) {
    throw new Error('Refused: unavailable, linked or non-local location');
  }
  assertWritable(root);
  if (await shareRoleOf(root)) throw new Error('Refused: shared locations are read-only for collections');
  await fs.access(root, constants.W_OK);
  return (await fs.lstat(root, { bigint: true })).dev;
}

export async function canEditCollection(root: string): Promise<boolean> {
  try {
    await writableRoot(root);
    return true;
  } catch {
    // This is a capability probe only. An actual write returns its refusal.
    return false;
  }
}

function validatePath(root: string, file: string): void {
  if (!path.isAbsolute(file) || isNetworkOrDevicePath(file) || file.split(/[\\/]/).includes('..') ||
      !isSameOrDescendantPath(path.resolve(root), path.resolve(file)) || hasMetaDirSegment(file) ||
      !path.relative(root, file).split(path.sep).every(isSafeSidecarName)) {
    throw new Error('Refused: invalid collection path');
  }
  assertLexicallyWithinAllowedRoot(file);
}

async function checkShareMarker(dir: string): Promise<void> {
  const marker = shareDescriptorPath(dir);
  assertRealMetaPath(dir, marker);
  try {
    await fs.lstat(marker);
    throw new Error('Refused: shared folder');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Reject junctions, mounts and share boundaries before opening a lock in
 * this directory. Recheck once more after any wait for another writer. */
async function checkDirectory(
  root: string, dev: bigint, dir: string, mode: 'write' | 'refresh' = 'write'
): Promise<void> {
  if (!(await checkLocationRoot(root))) throw new Error('Refused: location no longer available');
  const relative = path.relative(root, dir);
  let current = root;
  for (const part of ['', ...(relative ? relative.split(path.sep) : [])]) {
    const child = path.join(current, part);
    const stat = await fs.lstat(child, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      // Only a confirmed missing descendant may be handed to refreshPaths
      // for removal. Check the nearest existing ancestor and all path fences.
      if (mode === 'refresh' && part && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) break;
    current = child;
    if (!stat.isDirectory() || stat.dev !== dev) throw new Error('Refused: linked or mounted directory');
    await checkShareMarker(current);
  }
  if (foldPath(await fs.realpath(current)) !== foldPath(path.resolve(current)) || await shareRoleOf(root)) {
    throw new Error('Refused: redirected or shared location');
  }
  assertWithinAllowedRoot(dir);
  assertWritable(dir);
}

function checkSnapshot(stat: BigIntStats, edit: CollectionTagEdit): void {
  if (!edit.identity || identityFromStat(stat) !== edit.identity) {
    throw new Error('The original file was replaced or cannot be identified. Refresh this collection.');
  }
  // Indexer uses Stats.mtime (nearest millisecond). BigIntStats.mtime
  // truncates, so convert the nanosecond precision sample explicitly.
  const mtime = Math.round(Number(stat.mtimeMs) + Number(stat.mtimeNs % 1_000_000n) / 1_000_000);
  if (stat.isDirectory() !== edit.isDir || (!edit.isDir && Number(stat.size) !== edit.size) ||
      mtime !== edit.mtime) {
    throw new Error('The file changed since indexing. Refresh this collection.');
  }
}

async function checkEntry(
  filePath: string, dev: bigint, operation: CollectionTagEdit | 'refresh' | 'backfill'
): Promise<void> {
  const stat = await fs.lstat(filePath, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (operation === 'refresh' && error.code === 'ENOENT') return null;
    throw error;
  });
  if (stat) {
    if ((!stat.isFile() && !stat.isDirectory()) || stat.dev !== dev) throw new Error('Refused: linked or invalid entry');
    if (stat.isDirectory()) {
      await checkShareMarker(filePath);
      if (await shareRoleOf(filePath)) throw new Error('Refused: shared folder');
    }
    if (typeof operation === 'object') checkSnapshot(stat, operation);
  }
  assertWithinAllowedRoot(filePath);
  assertNotLocationRoot(filePath);
  assertWritable(filePath);
}

/** The sidecar lock serializes Whale writers, not external file operations. */
function beforePublish(edit: CollectionTagEdit): void {
  assertWithinAllowedRoot(edit.filePath);
  assertNotLocationRoot(edit.filePath);
  assertWritable(edit.filePath);
  checkSnapshot(lstatSync(edit.filePath, { bigint: true }), edit);
}

function strings(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const s of value) if (typeof s !== 'string' || !s.trim() || s.includes('\0')) return false;
  return true;
}

function validateBatch(edits: CollectionTagEdit[], workflow: string[]): void {
  if (!Array.isArray(edits) || !strings(workflow)) throw new Error('Refused: invalid collection batch');
  const seen = new Set<string>();
  for (const e of edits) {
    if (!e || typeof e.filePath !== 'string' || !strings(e.tags) || !strings(e.add) || !strings(e.remove) ||
        !Number.isSafeInteger(e.size) || e.size < 0 || typeof e.isDir !== 'boolean' ||
        !Number.isSafeInteger(e.mtime) || (!e.add.length && !e.remove.length) ||
        (e.identity !== undefined && (typeof e.identity !== 'string' || !/^[a-f0-9]{64}$/.test(e.identity))) ||
        e.add.some((tag) => /[\s\p{Cc}]/u.test(tag) || e.remove.includes(tag)) ||
        new Set(e.tags).size !== e.tags.length) {
      throw new Error('Refused: invalid collection tag edit');
    }
    const key = foldPath(path.resolve(e.filePath));
    if (seen.has(key)) throw new Error('Refused: duplicate collection path');
    seen.add(key);
  }
}

/** Never open a missing index on a metadata write. The collection's own
 * worker reply matters even if an overlapping location refreshed normally. */
async function syncCommitted(root: string, files: string[]): Promise<void> {
  const roots = getRawAllowedRoots().filter((candidate) => files.some((file) =>
    isSameOrDescendantPath(candidate, file)));
  const synced = await syncIndexAfterWrite(files, roots);
  const own = synced.find((outcome) => outcome.rootPath === root);
  if (!own || own.paths !== files.length || own.status === 'error') {
    throw new Error(own?.error ?? 'The collection index is missing or incomplete');
  }
}

/** Explicit retry for already committed items. No metadata writes. */
export async function refreshCollectionIndex(root: string, files: string[]): Promise<void> {
  if (!strings(files) || !files.length) throw new Error('Refused: invalid refresh paths');
  const dev = await writableRoot(root);
  const dirs = new Set<string>();
  for (const file of files) {
    validatePath(root, file);
    dirs.add(path.dirname(file));
  }
  await mapWithConcurrency([...dirs], 4, (dir) => checkDirectory(root, dev, dir, 'refresh'));
  await mapWithConcurrency(files, 8, (file) => checkEntry(file, dev, 'refresh'));
  await syncCommitted(root, files);
}

/** A legacy page stays readable even if none of its entries can be upgraded.
 * Only these exact paths may be refreshed. Do not enumerate their contents. */
export async function collectionBackfillPaths(root: string, files: string[]): Promise<string[]> {
  if (!Array.isArray(files) || !files.length) return [];
  let dev: bigint;
  try {
    dev = await writableRoot(root);
  } catch (error) {
    console.warn('[collection] skipping identity backfill:', message(error));
    return [];
  }
  return eligiblePaths(root, dev, files);
}

async function eligiblePaths(
  root: string, dev: bigint, files: string[], missing?: Set<string>
): Promise<string[]> {
  const seen = new Set<string>();
  const directories = new Map<string, Promise<void>>();
  let skipped = 0;
  let reason: string | undefined;
  const eligible = await mapWithConcurrency(files, 8, async (file) => {
    try {
      validatePath(root, file);
      const key = foldPath(path.resolve(file));
      if (seen.has(key)) return null;
      seen.add(key);
      const dir = path.dirname(file);
      let checked = directories.get(dir);
      if (!checked) {
        checked = checkDirectory(root, dev, dir);
        directories.set(dir, checked);
      }
      await checked;
      await checkEntry(file, dev, 'backfill');
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') missing?.add(file);
      skipped++;
      reason ??= message(error);
      return null;
    }
  });
  if (skipped) console.warn('[collection] skipped %d inaccessible entries, first error:', skipped, reason);
  return eligible.filter((file) => file !== null);
}

function validateVerificationPaths(root: string, files: string[]): void {
  const seen = new Set<string>();
  for (const file of files) {
    validatePath(root, file);
    const key = foldPath(path.resolve(file));
    if (seen.has(key)) throw new Error('Duplicate collection verification path');
    seen.add(key);
  }
}

/** Review only the visible page, independently of the stored query and its
 * possibly stale index. Reuse the non-recursive, migration-free disk reader.
 * Missing or disputed metadata is never displayed as an empty tag list. */
export async function reviewCollectionTags(root: string, files: string[]): Promise<CollectionReview[]> {
  if (!strings(files) || !files.length || files.length > 20) {
    throw new Error('Invalid collection review page');
  }
  const dev = await writableRoot(root);
  validateVerificationPaths(root, files);
  const missing = new Set<string>();
  const eligible = await eligiblePaths(root, dev, files, missing);
  const relative = new Map(eligible.map((file) => [file, path.relative(root, file).split(path.sep).join('/')]));
  const report = await buildCollectionReport(root, [...relative.values()]);
  const byPath = new Map(report.entries.map((item) => [item.path, item]));
  return files.map((filePath): CollectionReview => {
    const rel = relative.get(filePath);
    if (missing.has(filePath) || (rel && report.removed.includes(rel))) return { filePath, error: 'missing' };
    if (rel && report.conflicts.includes(rel)) return { filePath, error: 'conflict' };
    const item = rel && byPath.get(rel);
    if (!item || !item.identity) return { filePath, error: 'unavailable' };
    const { identity, tags, isDir, size, mtime } = item;
    return { filePath, identity, tags, isDir, size, mtime };
  });
}

/** An interrupted write is only confirmed by the marker committed with its
 * sidecar, never by a coincidental set of tags, or by a missing receipt.
 * No sidecar write, lock acquisition or migration is allowed during recovery. */
export async function verifyCollectionTags(
  root: string, proofs: CollectionProof[], pendingIndex: string[]
): Promise<CollectionVerificationResult> {
  if (!Array.isArray(proofs) || !strings(pendingIndex) || !proofs.every((item) => item &&
      typeof item.filePath === 'string' && isFileIdentity(item.identity) && isOperationId(item.operationId))) {
    throw new Error('Invalid collection verification request');
  }
  const dev = await writableRoot(root);
  const files = [...proofs.map((item) => item.filePath), ...pendingIndex];
  validateVerificationPaths(root, files);
  const eligible = new Set(await eligiblePaths(root, dev, files));
  const groups = new Map<string, CollectionProof[]>();
  for (const item of proofs) {
    if (!eligible.has(item.filePath)) continue;
    const key = item.operationId + path.dirname(item.filePath);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const proven = new Set<string>();
  await mapWithConcurrency([...groups.values()], 4, async (group) => {
    const dir = path.dirname(group[0].filePath);
    try {
      await checkDirectory(root, dev, dir);
      const names = group.map(({ filePath }) => path.basename(filePath));
      const commits = await readCollectionCommits(dir, names, group[0].operationId);
      for (const item of group) {
        if (commits.get(path.basename(item.filePath))?.identity === item.identity) proven.add(item.filePath);
      }
    } catch (error) {
      // Other directories can still be proved. Preserve these unknowns.
      console.warn('[collection] verification unavailable', dir, error);
    }
  });
  const confirmed = proofs.filter((item) => proven.has(item.filePath)).map((item) => item.filePath);
  const indexErrors: CollectionVerificationResult['indexErrors'] = [];
  const targets: string[] = [];
  for (const filePath of [...pendingIndex, ...confirmed]) {
    if (eligible.has(filePath)) targets.push(filePath);
    else indexErrors.push({ filePath, error: 'Collection entry is no longer accessible' });
  }
  // Bounded, exact-file refresh. A confirmed directory is not a request to
  // crawl its descendants, even when recovering a very large collection.
  for (let offset = 0; offset < targets.length; offset += 300) {
    const batch = targets.slice(offset, offset + 300);
    try {
      assertWritable(root);
      for (const file of batch) {
        assertWithinAllowedRoot(file);
        assertWritable(file);
      }
      const paths = batch.map((file) => path.relative(root, file).split(path.sep).join('/'));
      const result = await request('index:refreshPaths', { rootPath: root, paths, collectionOnly: 'verify' });
      if (result.incomplete || result.count !== paths.length) {
        // A disputed or vanished sibling must not keep the entire batch
        // in the refresh queue across future restarts.
        const refreshed = new Set(result.refreshed);
        const pending = batch.filter((_, i) => !refreshed.has(paths[i]));
        if (!pending.length || pending.length + result.count !== batch.length || refreshed.size !== result.count) {
          throw new Error('Collection index refresh is incomplete');
        }
        for (const filePath of pending) indexErrors.push({ filePath, error: 'Collection index refresh is incomplete' });
      }
    } catch (error) {
      for (const filePath of batch) indexErrors.push({ filePath, error: message(error) });
    }
  }
  return { confirmed, indexErrors };
}

/** The sidecar receipts remain authoritative even when the journal could
 * not checkpoint a directory. Callers can still persist the final state. */
export class CollectionTagProgressError extends AggregateError {
  constructor(errors: unknown[], readonly results: CollectionTagResult[]) {
    super(errors, 'Could not record collection tag progress: ' + message(errors[0]));
    this.name = 'CollectionTagProgressError';
  }
}

export async function editCollectionTags(
  root: string, edits: CollectionTagEdit[], workflowValues: string[],
  onProgress?: (receipts: CollectionTagResult[]) => Promise<void>, operationId?: string
): Promise<CollectionTagResult[]> {
  validateBatch(edits, workflowValues);
  if (!edits.length) return [];
  const progressErrors: unknown[] = [];
  async function report(receipts: CollectionTagResult[]): Promise<void> {
    if (!onProgress || !receipts.length) return;
    try {
      // Keep the checkpoint independent of subsequent index errors.
      await onProgress(structuredClone(receipts));
    } catch (error) {
      // Rejecting a mapper here would leave the other workers running after
      // the caller had already moved on to finalizing its recovery record.
      progressErrors.push(error);
    }
  }
  function finish(receipts: CollectionTagResult[]): CollectionTagResult[] {
    if (progressErrors.length) throw new CollectionTagProgressError(progressErrors, receipts);
    return receipts;
  }
  let dev: bigint;
  try {
    dev = await writableRoot(root);
  } catch (error) {
    const refused = edits.map(({ filePath, identity }) => ({ filePath, identity, error: message(error) }));
    await report(refused);
    return finish(refused);
  }
  const workflow = new Set(workflowValues);
  const groups = new Map<string, CollectionTagEdit[]>();
  const results = new Map<string, CollectionTagResult>();
  function receipt({ filePath, identity }: CollectionTagEdit): CollectionTagResult {
    const result = results.get(filePath)!;
    return 'error' in result && identity ? { ...result, identity } : result;
  }
  const invalid: CollectionTagEdit[] = [];
  for (const edit of edits) {
    try {
      validatePath(root, edit.filePath);
      if (!edit.identity) throw new Error('Missing file identity. Rebuild the index and reselect the file.');
      const dir = path.dirname(edit.filePath);
      const group = groups.get(dir) ?? [];
      group.push(edit);
      groups.set(dir, group);
    } catch (error) {
      results.set(edit.filePath, { filePath: edit.filePath, error: message(error) });
      invalid.push(edit);
    }
  }
  if (onProgress && invalid.length) await report(invalid.map(receipt));
  await mapWithConcurrency([...groups], 4, async ([dir, group]) => {
    try {
      await checkDirectory(root, dev, dir);
      await mapWithConcurrency(group, 8, async (edit) => {
        const { filePath } = edit;
        try {
          await checkEntry(filePath, dev, edit);
        } catch (error) {
          results.set(filePath, { filePath, error: message(error) });
        }
      });
      const eligible = group.filter((edit) => !results.has(edit.filePath));
      let underLock: Promise<void> | undefined;
      const committed = await editCollectionDirectoryTags(eligible, workflow, async (edit) => {
        await (underLock ??= checkDirectory(root, dev, dir));
        await checkEntry(edit.filePath, dev, edit);
      }, beforePublish, operationId);
      for (const result of committed) results.set(result.filePath, result);
    } catch (error) {
      for (const { filePath } of group) {
        if (!results.has(filePath)) results.set(filePath, { filePath, error: message(error) });
      }
    }
    // The directory lock is released. A slow journal cannot block other
    // writers, and a journal failure is never a reason to replay a write.
    if (onProgress) await report(group.map(receipt));
  });
  const ordered = edits.map(receipt);
  const saved = ordered.filter((result) => 'tags' in result);
  if (saved.length) {
    try {
      await syncCommitted(root, saved.map(({ filePath }) => filePath));
    } catch (error) {
      for (const result of saved) result.indexError = message(error);
    }
  }
  return finish(ordered);
}
