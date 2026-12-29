import { isFileIdentity, receiptKey, reconcile, type CollectionRecovery } from '../shared/collection-receipts';
import type { CollectionTagEdit, CollectionTagResult } from '../shared/ipc-types';
import { editCollectionTags, CollectionTagProgressError } from './collection-tags';
import { persistRead, writeCollectionReceipt } from './persist-storage';

const running = new Set<string>();

// redux-persist may catch a rejected storage promise. Check the actual
// checkpoint, including a just-pinned collection, before touching sidecars.
async function checkpoint(root: string, edits: CollectionTagEdit[], id: string): Promise<CollectionRecovery> {
  const raw = await persistRead('persist:whale-root');
  const profile = JSON.parse(raw ?? '{}') as { savedsearches?: string };
  const { collectionRecovery, collections } = JSON.parse(profile.savedsearches ?? '{}') as {
    collectionRecovery?: CollectionRecovery[];
    collections?: { id: string; locationId: string; rootPath: string }[];
  };
  const matches = collectionRecovery?.filter((entry) => entry?.operationId === id);
  const pending = matches?.[0];
  const paths = new Set(pending?.uncertain);
  const proofs = new Map(pending?.proofs?.map((item) => [item.filePath, item]));
  if (!pending || matches?.length !== 1 || pending.version !== 1 || pending.rootPath !== root ||
      !collections?.some((item) => item.id === pending.collectionId &&
        item.locationId === pending.locationId && item.rootPath === root) ||
      !edits.length || pending.proofs?.length !== proofs.size ||
      !edits.every(({ filePath, identity }) => {
        const proof = proofs.get(filePath);
        return paths.delete(filePath) && isFileIdentity(identity) &&
          proof?.operationId === id && proof.identity === identity;
      })) {
    throw new Error('Collection write checkpoint not saved. Check available storage and try again.');
  }
  // A single-file retry can coexist with earlier, unrelated unknown paths.
  const prior = { ...pending, uncertain: [...paths] };
  const remaining = pending.proofs?.filter(({ filePath }) => paths.has(filePath));
  if (remaining?.length) prior.proofs = remaining;
  else delete prior.proofs;
  return prior;
}

/** The root profile is the write-ahead record. A separate atomic receipt
 * survives process termination between a directory commit and the IPC reply.
 * A missing receipt is never evidence that an operation may be repeated. */
export async function journalCollectionTags(
  root: string, edits: CollectionTagEdit[], workflow: string[], operationId: string
): Promise<CollectionTagResult[]> {
  const key = receiptKey(operationId);
  if (running.has(key)) throw new Error('Collection operation is already active');
  running.add(key);
  try {
    let prior: CollectionRecovery;
    try {
      prior = await checkpoint(root, edits, operationId);
    } catch (error) {
      // Confirmed preflight failure: no write was attempted.
      const message = error instanceof Error ? error.message : String(error);
      return edits.map(({ filePath }) => ({ filePath, error: message }));
    }
    if (await persistRead(key) !== null) throw new Error('Collection operation already recorded');
    const completed: CollectionTagResult[] = [];
    const save = (results: CollectionTagResult[]) => writeCollectionReceipt(key, JSON.stringify({
      ...prior, ...reconcile(prior, edits, results, operationId),
    }));
    // Directory callbacks overlap. Serialize snapshots in completion order so
    // a late write cannot overwrite more recent receipts.
    let queue = Promise.resolve();
    const progress = (rows: CollectionTagResult[]) => {
      for (const row of rows) {
        completed.push('tags' in row ? { ...row, indexError: 'Index refresh pending' } : row);
      }
      const task = queue.then(() => save(completed));
      queue = task.catch((error: unknown) => console.error('[collection] checkpoint failed', error));
      return task;
    };
    let results: CollectionTagResult[];
    try {
      results = await editCollectionTags(root, edits, workflow, progress, operationId);
    } catch (error) {
      if (!(error instanceof CollectionTagProgressError)) throw error;
      results = error.results;
    }
    // Preserve actual sidecar success even if the disk filled up during
    // indexing. The renderer still has to persist the confirmed result.
    try {
      await save(results);
    } catch (error) {
      console.error('[collection] final receipt write failed', error);
    }
    return results;
  } finally {
    running.delete(key);
  }
}
