import type { App } from 'electron';
import { constants, lstatSync, promises as fs, realpathSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  isOperationId, matchesCollectionReceipt, validRecovery, type CollectionRecovery,
} from '../shared/collection-receipts';
import { localVolume } from './local-volume';
import { CASE_INSENSITIVE_FS, foldPath } from './path-fold';

export const receiptTemp = /^\.whale-collection-([a-f0-9]{32})-([1-9][0-9]{0,9})-[a-f0-9]{32}\.tmp$/;
export const genericTemp = /^\.whale-[a-f0-9]{32}\.tmp$/;
export const compactReceiptLimit = 32n * 1024n * 1024n;
export type ReceiptApp = Pick<App, 'getPath' | 'hasSingleInstanceLock'>;

/** Only a uniquely bound, pending operation from the startup profile can
 * authorize cleanup. Never use a temp to recover or publish a result. */
export function checkpoints(profile: string, titles?: Map<string, string>): Map<string, CollectionRecovery> {
  const { savedsearches } = JSON.parse(profile) as { savedsearches?: string };
  const { collections, collectionRecovery } = JSON.parse(savedsearches ?? '{}') as {
    collections?: { id: string; locationId: string; rootPath: string; name?: string }[];
    collectionRecovery?: CollectionRecovery[];
  };
  const pending = new Map<string, CollectionRecovery>();
  if (!Array.isArray(collections)) return pending;
  if (titles) {
    for (const item of collections) {
      if (typeof item?.name !== 'string' || !item.name.trim() || !item.id || !item.locationId ||
          !item.rootPath || collections.filter((entry) => entry?.id === item.id).length !== 1) continue;
      titles.set(JSON.stringify([item.id, item.locationId, item.rootPath]), item.name);
    }
  }
  if (!Array.isArray(collectionRecovery)) return pending;
  const seen = new Set<string>();
  for (const record of collectionRecovery) {
    const id = record?.operationId;
    if (!isOperationId(id)) continue;
    if (seen.has(id)) {
      pending.delete(id);
      continue;
    }
    seen.add(id);
    if (!validRecovery(record, false, CASE_INSENSITIVE_FS) || !record.uncertain.length ||
        (record.proofs && !record.proofs.some((proof) => proof.operationId === id)) ||
        !path.isAbsolute(record.rootPath)) continue;
    const bound = collections.filter((item) => item?.id === record.collectionId);
    if (bound.length === 1 && bound[0].locationId === record.locationId && bound[0].rootPath === record.rootPath) {
      pending.set(id, record);
    }
  }
  return pending;
}

export function ownerExited(pid: number): boolean {
  if (pid === process.pid || pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function onlyFields(value: object, fields: string[]): boolean {
  return Object.keys(value).every((field) => fields.includes(field));
}

/** Cleanup is stricter than recovery. An exact copy of the intent is not
 * progress and a foreign extension to the schema is not ours to delete. */
export function knownReceiptFields(next: CollectionRecovery): boolean {
  return onlyFields(next, ['version', 'operationId', 'collectionId', 'locationId', 'rootPath',
      'saved', 'add', 'remove', 'failures', 'indexErrors', 'uncertain', 'proofs']) &&
    (next.proofs ?? []).every((proof) => onlyFields(proof, ['filePath', 'operationId', 'identity'])) &&
    next.indexErrors.every((row) => onlyFields(row, ['filePath', 'error'])) &&
    next.failures.every((row) => onlyFields(row, ['filePath', 'identity', 'tags', 'mtime', 'size', 'isDir', 'error']));
}

export function journalProgress(before: CollectionRecovery, next: CollectionRecovery): boolean {
  if (!matchesCollectionReceipt(before, next, CASE_INSENSITIVE_FS) ||
      next.uncertain.length >= before.uncertain.length || !knownReceiptFields(next)) return false;
  const proofs = new Map(before.proofs?.map((proof) => [proof.filePath, proof]));
  const unknown = new Set(next.uncertain);
  const retained = before.proofs?.filter((proof) => unknown.has(proof.filePath)) ?? [];
  if (retained.length !== (next.proofs?.length ?? 0)) return false;
  return (next.proofs ?? []).every((proof) => proofs.get(proof.filePath)?.operationId === proof.operationId &&
    proofs.get(proof.filePath)?.identity === proof.identity);
}

function matchesTemp(bytes: Buffer, pending: Map<string, CollectionRecovery>, id?: string): boolean {
  let receipt: CollectionRecovery;
  try {
    receipt = JSON.parse(bytes.toString('utf8'));
  } catch {
    // Only a dedicated name and an exact prefix of the known header can
    // identify a torn write. Never discard unchecked bytes after it: they
    // could contain a conflicting operation ID or an unrelated payload.
    const record = id && pending.get(id);
    if (!record) return false;
    const { version, collectionId, locationId, rootPath } = record;
    const header = Buffer.from(JSON.stringify({ version, collectionId, locationId, rootPath }).slice(0, -1) + ',');
    return bytes.length <= header.length && bytes.equals(header.subarray(0, bytes.length));
  }
  const key = receipt?.operationId;
  if (!isOperationId(key) || (id && id !== key)) return false;
  const before = pending.get(key);
  // The old generic name is also used for ordinary atomic writes. Require
  // the exact compact encoding and schema of a matching journal snapshot.
  return !!before && journalProgress(before, receipt) && bytes.equals(Buffer.from(JSON.stringify(receipt)));
}

export function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return b.isFile() && b.nlink === 1n && a.dev === b.dev && a.ino === b.ino &&
    a.birthtimeNs === b.birthtimeNs && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size;
}

export async function receiptDirectory(app: ReceiptApp) {
  if (!app.hasSingleInstanceLock?.()) return;
  const userData = app.getPath('userData');
  const dir = path.join(userData, 'persist');
  if (!path.isAbsolute(userData) || !await localVolume(dir)) return;
  const owner = await fs.lstat(userData, { bigint: true });
  if (!owner.isDirectory()) return;
  const base = await fs.lstat(dir, { bigint: true });
  if (!base.isDirectory() || !base.ino || base.dev !== owner.dev ||
      foldPath(await fs.realpath(dir)) !== foldPath(dir)) return;
  return { userData, dir, base };
}

export function sameDirectory(dir: string, base: BigIntStats): boolean {
  const current = lstatSync(dir, { bigint: true });
  return current.isDirectory() && current.dev === base.dev && current.ino === base.ino &&
    foldPath(realpathSync.native(dir)) === foldPath(dir);
}

/** The Electron lock is scoped to userData. Unlike shared folder writes,
 * only this local profile has an exclusive startup boundary. Run once on
 * the first root read, never as a sweep in the general atomic writer. */
export async function cleanupCollectionReceiptTemps(
  app: ReceiptApp, profile: string, startedAt = performance.timeOrigin,
  protectedNames?: ReadonlySet<string>, expectedBase?: BigIntStats
): Promise<void> {
  if (!app.hasSingleInstanceLock?.()) return;
  const pending = checkpoints(profile);
  if (!pending.size) return;
  const location = await receiptDirectory(app);
  if (!location) return;
  const { userData, dir, base } = location;
  if (expectedBase && (!expectedBase.isDirectory() || expectedBase.dev !== base.dev ||
      expectedBase.ino !== base.ino || expectedBase.birthtimeNs !== base.birthtimeNs)) return;
  const source = await fs.lstat(path.join(dir, 'persist_whale-root.json'), { bigint: true });
  if (!source.isFile() || source.nlink !== 1n || source.dev !== base.dev) return;
  const cutoff = BigInt(Math.floor(startedAt)) * 1_000_000n;
  for (const name of await fs.readdir(dir)) {
    // A restored receipt can be an old single link with a valid checkpoint.
    // Keep every name reserved by this session's move recovery.
    if (protectedNames?.has(name)) continue;
    const match = receiptTemp.exec(name);
    if (match ? !pending.has(match[1]) || !ownerExited(Number(match[2])) : !genericTemp.test(name)) continue;
    if (!app.hasSingleInstanceLock()) return;
    const file = path.join(dir, name);
    try {
      const original = await fs.lstat(file, { bigint: true });
      // Never follow links or read arbitrarily large, unrelated temporaries.
      if (!original.isFile() || !original.ino || original.nlink !== 1n || original.dev !== base.dev ||
          original.birthtimeNs >= cutoff || original.mtimeNs >= cutoff || original.ctimeNs >= cutoff ||
          original.size > compactReceiptLimit) continue;
      const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        if (!sameFile(original, await fd.stat({ bigint: true })) ||
            !matchesTemp(await fd.readFile(), pending, match?.[1])) continue;
      } finally {
        await fd.close();
      }
      // Recheck the lease, parent and entry after every asynchronous read.
      // A delayed cleanup must never apply to a replacement at the same name.
      if (!app.hasSingleInstanceLock() || app.getPath('userData') !== userData) return;
      if (!sameDirectory(dir, base)) return;
      if (sameFile(original, lstatSync(file, { bigint: true }))) await fs.unlink(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[persist-storage] cannot clean up collection receipt temp', name, error);
      }
    }
  }
}
