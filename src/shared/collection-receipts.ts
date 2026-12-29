import { isSameOrDescendantPath } from './path-fold';
import { isGeoTag } from './tags';
import type { CollectionProof, CollectionTagEdit, CollectionTagResult } from './ipc-types';

export function isOperationId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
}

export function receiptKey(operationId: string): string {
  if (!isOperationId(operationId)) throw new Error('Invalid collection operation');
  return 'collection-' + operationId;
}

type Failure = Omit<CollectionTagEdit, 'add' | 'remove'> & { identity: string; error: string };

/** One intent per batch. Confirmed writes contribute only to the count.
 * Index failures and unconfirmed receipts never carry a retryable edit. */
export interface CollectionBatch {
  /** Only present until the final receipt has been merged into the user's profile. */
  operationId?: string;
  /** Original identities of unresolved paths. Survives consumption of the
   * IPC receipt, including a second crash while checking the first one. */
  proofs?: CollectionProof[];
  saved: number;
  add: string[];
  remove: string[];
  failures: Failure[];
  indexErrors: { filePath: string; error: string }[];
  uncertain: string[];
}

export interface CollectionRecovery extends CollectionBatch {
  version: 1;
  collectionId: string;
  locationId: string;
  rootPath: string;
}

export function isFileIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function pendingCount(batch: CollectionBatch): number {
  return batch.failures.length + batch.indexErrors.length + batch.uncertain.length;
}

/** Only an explicit rejection is retryable. In particular, an interrupted
 * response must not turn an already committed path into a second write. */
export function reconcile(
  previous: CollectionBatch | null, edits: CollectionTagEdit[], results: CollectionTagResult[], operationId?: string
): CollectionBatch {
  const byPath = new Map<string, CollectionTagResult | null>();
  for (const result of results) {
    byPath.set(result.filePath, byPath.has(result.filePath) ? null : result);
  }
  const attempted = new Set(edits.map((edit) => edit.filePath));
  const proofs = previous?.proofs?.filter((item) => !attempted.has(item.filePath)) ?? [];
  const report: CollectionBatch = {
    add: edits[0].add, remove: edits[0].remove, saved: previous?.saved ?? 0,
    failures: previous?.failures.filter((item) => !attempted.has(item.filePath)) ?? [],
    indexErrors: previous?.indexErrors.slice() ?? [],
    uncertain: previous?.uncertain.slice() ?? [],
  };
  for (const edit of edits) {
    const { filePath } = edit;
    const result = byPath.get(filePath);
    if (!result) {
      report.uncertain.push(filePath);
      if (isOperationId(operationId) && isFileIdentity(edit.identity)) {
        proofs.push({ filePath, identity: edit.identity, operationId });
      }
    } else if ('error' in result) {
      // Never replace the original indexed identity with a newer occupant's.
      const { identity, tags, mtime, size, isDir } = edit;
      if (!isFileIdentity(identity)) throw new Error('Missing collection file identity');
      report.failures.push({ filePath, identity, tags, mtime, size, isDir, error: result.error });
    } else {
      report.saved++;
      if (result.indexError !== undefined) report.indexErrors.push({ filePath, error: result.indexError });
    }
  }
  if (proofs.length) report.proofs = proofs;
  if (!report.failures.length) {
    report.add = [];
    report.remove = [];
  }
  return report;
}

function validTags(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((t) => typeof t === 'string' && t.trim() && !t.includes('\0')) &&
    new Set(value).size === value.length;
}

/** Reject an inconsistent record as a whole. Never synthesize an edit from
 * current search hits or upgrade a legacy path-only record to a file ID. */
export function validRecovery(record: CollectionRecovery, allowResolved: boolean, caseInsensitive: boolean): boolean {
  if (!record || record.version !== 1 ||
    (record.operationId !== undefined && !isOperationId(record.operationId)) || ![record.collectionId, record.locationId, record.rootPath]
    .every((id) => typeof id === 'string' && id.trim()) ||
    !Number.isSafeInteger(record.saved) || record.saved < 0 ||
    !Array.isArray(record.failures) || !Array.isArray(record.indexErrors) || !Array.isArray(record.uncertain) ||
    record.indexErrors.length > record.saved || (!allowResolved && !pendingCount(record)) ||
    !validTags(record.add) || !validTags(record.remove)) return false;
  if (record.failures.length && !record.add.length && !record.remove.length) return false;
  const remove = new Set(record.remove);
  if (record.add.some((tag) => remove.has(tag) || /[\s\p{Cc}]/u.test(tag) || isGeoTag(tag)) ||
      record.remove.some(isGeoTag)) return false;
  if (record.proofs !== undefined) {
    const unknown = new Set(record.uncertain);
    if (!Array.isArray(record.proofs) || !record.proofs.every((entry) => entry &&
        unknown.delete(entry.filePath) && isFileIdentity(entry.identity) && isOperationId(entry.operationId))) {
      return false;
    }
  }

  const root = record.rootPath.replaceAll('\\', '/').replace(/\/+$/, '');
  const visited = new Set<string>();
  function validPath(path: string): boolean {
    if (typeof path !== 'string' || !isSameOrDescendantPath(record.rootPath, path, caseInsensitive)) return false;
    const normalized = path.replaceAll('\\', '/');
    const key = caseInsensitive ? normalized.toLowerCase() : normalized;
    if (!normalized.startsWith(root + '/') || visited.has(key)) return false;
    visited.add(key);
    return normalized.slice(root.length + 1).split('/').every((part) =>
      !!part && part !== '.' && part !== '..' && part.toLowerCase() !== '.whale' &&
      !part.includes(':') && !part.includes('\0'));
  }
  return record.failures.every((entry) => entry && validPath(entry.filePath) &&
      typeof entry.error === 'string' && isFileIdentity(entry.identity) &&
      Number.isSafeInteger(entry.mtime) && Number.isSafeInteger(entry.size) && entry.size >= 0 &&
      typeof entry.isDir === 'boolean' && validTags(entry.tags)) &&
    record.indexErrors.every((item) => item && validPath(item.filePath) && typeof item.error === 'string') &&
    record.uncertain.every(validPath);
}

export function matchesCollectionReceipt(
  before: CollectionRecovery, next: CollectionRecovery, caseInsensitive: boolean
): boolean {
  if (!validRecovery(next, true, caseInsensitive) || next.operationId !== before.operationId ||
      next.collectionId !== before.collectionId || next.locationId !== before.locationId ||
      next.rootPath !== before.rootPath || next.saved < before.saved ||
      next.saved + next.failures.length + next.uncertain.length !==
        before.saved + before.failures.length + before.uncertain.length) return false;
  // A retry can carry forward older manual reviews and proofs. A receipt
  // for this attempt cannot consume those rows or turn them into failures.
  // Profiles predating per-path proofs still accept their own formal receipt.
  const attempted = new Map(before.proofs?.map((proof) => [proof.filePath, proof]));
  const unknown = new Set(next.uncertain);
  if (before.proofs && before.uncertain.some((file) =>
    !unknown.has(file) && attempted.get(file)?.operationId !== before.operationId)) return false;
  const paths = new Set(before.uncertain);
  const retained = new Map(before.failures.map((item) => [item.filePath, item]));
  const stale = new Set(before.indexErrors.map((item) => item.filePath));
  // A successful path (even one needing an index refresh) cannot re-enter
  // a write queue. Preserve any failures not included in this retry.
  for (const row of next.failures) {
    if (paths.has(row.filePath)) {
      if (before.proofs && attempted.get(row.filePath)?.identity !== row.identity) return false;
      continue;
    }
    if (JSON.stringify(retained.get(row.filePath)) !== JSON.stringify(row)) return false;
    retained.delete(row.filePath);
  }
  for (const row of next.indexErrors) {
    if (!stale.delete(row.filePath) && !paths.has(row.filePath)) return false;
  }
  return !stale.size && !retained.size && next.uncertain.every((path) => paths.has(path));
}
