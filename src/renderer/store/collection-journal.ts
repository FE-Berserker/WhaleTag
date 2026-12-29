import { isOperationId, matchesCollectionReceipt, receiptKey } from '../../shared/collection-receipts';
import { CASE_INSENSITIVE_FS } from '../services/path-util';
import { pendingCount, validRecovery, type CollectionRecovery } from '../domain/collection-recovery';

// Only delete a receipt after the atomic root write that supersedes its
// operation id. A crash during restore will repeat the same merge on boot.
const known = new Set<string>();

function profile(value: string) {
  if (!value.includes('collectionRecovery')) return;
  const root = JSON.parse(value) as { savedsearches?: string };
  const searches = JSON.parse(root.savedsearches ?? '{}') as { collectionRecovery?: CollectionRecovery[] };
  const records = searches.collectionRecovery;
  return Array.isArray(records) ? { root, searches, records } : undefined;
}

export async function restoreCollectionReceipts(value: string): Promise<string> {
  const data = profile(value);
  if (!data) return value;
  const { root, searches, records } = data;
  const restored: CollectionRecovery[] = [];
  for (const record of records) {
    const id = record?.operationId;
    if (!isOperationId(id) || !validRecovery(record)) {
      restored.push(record);
      continue;
    }
    const pending = { ...record };
    delete pending.operationId;
    // I/O failure must reject rehydration so a transient read error cannot
    // overwrite the only durable checkpoint with defaults.
    const text = await window.whale.persistRead(receiptKey(id));
    if (text !== null) {
      try {
        const receipt = JSON.parse(text) as CollectionRecovery;
        if (!matchesCollectionReceipt(record, receipt, CASE_INSENSITIVE_FS)) throw new Error('Unmatched collection receipt');
        delete receipt.operationId;
        // A receipt cannot supply a replacement file identity. Always use
        // the pre-write checkpoint and keep only its unresolved paths.
        const unknown = new Set(receipt.uncertain);
        const proofs = record.proofs?.filter((proof) => unknown.has(proof.filePath));
        if (proofs?.length) receipt.proofs = proofs;
        else delete receipt.proofs;
        if (pendingCount(receipt)) restored.push(receipt);
        known.add(id);
        continue;
      } catch (error) {
        console.error('[collection] damaged receipt, retaining for inspection', error);
      }
    }
    // Killed before the first directory receipt. Force index verification.
    restored.push(pending);
  }
  searches.collectionRecovery = restored;
  return JSON.stringify({ ...root, savedsearches: JSON.stringify(searches) });
}

export async function acknowledgeCollectionReceipts(value: string): Promise<void> {
  if (!known.size && !value.includes('operationId')) return;
  const current = new Set(profile(value)?.records.map((record) => record?.operationId).filter(isOperationId));
  for (const id of current) known.add(id);
  for (const id of known) {
    if (current.has(id)) continue;
    try {
      await window.whale.persistDelete(receiptKey(id));
      known.delete(id);
    } catch (error) {
      // The newer profile is already durable. Retry cleanup on the next save.
      console.warn('[collection] receipt cleanup failed', error);
    }
  }
}
