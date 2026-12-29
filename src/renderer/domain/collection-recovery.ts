import type {
  CollectionReview, CollectionReviewSnapshot, CollectionTagEdit, CollectionVerificationResult,
} from '../../shared/ipc-types';
import { CASE_INSENSITIVE_FS } from '../services/path-util';
import {
  isFileIdentity, validRecovery as validate, pendingCount, type CollectionBatch, type CollectionRecovery,
} from '../../shared/collection-receipts';

export { isFileIdentity, pendingCount, type CollectionBatch, type CollectionRecovery };

export function validRecovery(record: CollectionRecovery, allowResolved = false): boolean {
  return validate(record, allowResolved, CASE_INSENSITIVE_FS);
}

/** An older path-only entry can coexist with a newer, interrupted retry. */
export function manualReviewPaths(batch: CollectionBatch | null): string[] {
  if (!batch || batch.operationId) return [];
  const bound = new Set(batch.proofs?.map(({ filePath }) => filePath));
  return batch.uncertain.filter((filePath) => !bound.has(filePath));
}

export function sameReview(before: CollectionReviewSnapshot, current?: CollectionReview): boolean {
  return !!current && !('error' in current) && before.filePath === current.filePath &&
    isFileIdentity(before.identity) && before.identity === current.identity &&
    before.size === current.size && before.mtime === current.mtime && before.isDir === current.isDir &&
    before.tags.length === current.tags.length && before.tags.every((tag, i) => tag === current.tags[i]);
}

/** Consume positive confirmations exactly once. Lack of evidence is not a
 * failed edit. It must never expose a new retry button. */
export function applyCollectionVerification(
  record: CollectionRecovery, result: CollectionVerificationResult
): CollectionBatch {
  const eligible = new Set(record.proofs?.map((item) => item.filePath));
  if (!Array.isArray(result?.confirmed) || !result.confirmed.every((file) => eligible.delete(file)) ||
      !Array.isArray(result.indexErrors)) throw new Error('Unexpected collection confirmation');
  const confirmed = new Set(result.confirmed);
  const refreshed = new Set([...record.indexErrors.map((item) => item.filePath), ...confirmed]);
  for (const row of result.indexErrors) {
    if (!row || typeof row.error !== 'string' || !refreshed.delete(row.filePath)) {
      throw new Error('Unexpected collection index result');
    }
  }
  if (!confirmed.size && !refreshed.size) return record;
  const proofs = record.proofs?.filter((item) => !confirmed.has(item.filePath));
  return {
    saved: record.saved + confirmed.size, failures: record.failures, add: record.add, remove: record.remove,
    indexErrors: result.indexErrors, uncertain: record.uncertain.filter((file) => !confirmed.has(file)),
    ...(proofs?.length && { proofs }),
  };
}

/** Only whitelisted snapshot fields cross back to main on a manual retry. */
export function retryEdits(batch: CollectionBatch, only?: string): CollectionTagEdit[] {
  return batch.failures.filter((item) => only === undefined || item.filePath === only)
    .map(({ filePath, identity, tags, mtime, size, isDir }) => ({
      filePath, identity, tags, mtime, size, isDir, add: batch.add, remove: batch.remove,
    }));
}
