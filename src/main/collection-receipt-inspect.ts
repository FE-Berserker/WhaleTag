import { createHash } from 'node:crypto';
import { constants, promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { isOperationId, validRecovery, type CollectionRecovery } from '../shared/collection-receipts';
import { checkpoints, compactReceiptLimit, journalProgress, knownReceiptFields, sameFile } from './collection-receipt-cleanup';
import { CASE_INSENSITIVE_FS } from './path-fold';

type Header = Pick<CollectionRecovery, 'collectionId' | 'locationId' | 'rootPath'> & { operationId: string };
export interface Bindings {
  records: Map<string, CollectionRecovery>;
  titles: Map<string, string>;
}
export interface Inspection {
  digest: string;
  operationId: string;
  collectionName?: string;
  state: 'verified' | 'unbound' | 'invalid';
}

/** Restricted to an interrupted move. The reviewer proves both names
 * point here; profile reads and published receipts always use sameFile. */
export function sameReceiptPair(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.nlink === 2n && b.nlink === 2n && a.ino !== 0n &&
    a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size;
}

/** Never follow a link or read beyond the length seen before opening. */
async function inspectFile<T>(
  file: string, stat: BigIntStats, inspect: (fd: fs.FileHandle) => Promise<T>, matches = sameFile
): Promise<T> {
  const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!matches(stat, await fd.stat({ bigint: true }))) throw new Error('Changed before open');
    const result = await inspect(fd);
    if (!matches(stat, await fd.stat({ bigint: true })) || !matches(stat, await fs.lstat(file, { bigint: true }))) {
      throw new Error('Changed during inspection');
    }
    return result;
  } finally {
    await fd.close();
  }
}

async function readAt(fd: fs.FileHandle, position: number, bytes: Buffer): Promise<Buffer> {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, position + offset);
    if (!bytesRead) throw new Error('Short read');
    offset += bytesRead;
  }
  return bytes;
}

/** A profile write can acknowledge the operation before settings open. Its
 * pre-session backup may still attest to that operation. Never restore it. */
export async function receiptBindings(dir: string, dev: bigint): Promise<Bindings> {
  const result: Bindings = { records: new Map(), titles: new Map() };
  for (const name of ['persist_whale-root.json.bak', 'persist_whale-root.json']) {
    const file = path.join(dir, name);
    try {
      const stat = await fs.lstat(file, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || !stat.ino || stat.dev !== dev || stat.size > compactReceiptLimit) continue;
      const bytes = await inspectFile(file, stat, (fd) => readAt(fd, 0, Buffer.allocUnsafe(Number(stat.size))));
      for (const [id, record] of checkpoints(bytes.toString('utf8'), result.titles)) result.records.set(id, record);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[collection] receipt binding unavailable', name);
      }
    }
  }
  return result;
}

/** Recognize the compact journal header without parsing a giant value.
 * A header alone never proves ownership or authorizes trash. */
function readHeader(text: string): Header | undefined {
  const end = /,"operationId":"[a-f0-9]{32}"/.exec(text);
  if (!end) return;
  try {
    const head = JSON.parse(text.slice(0, end.index + end[0].length) + '}') as Header & { version: number };
    if (head.version === 1 && typeof head.collectionId === 'string' && head.collectionId &&
        typeof head.locationId === 'string' && head.locationId && typeof head.rootPath === 'string' &&
        path.isAbsolute(head.rootPath) && isOperationId(head.operationId)) return head;
  } catch {
    // Unrecognized bytes may be an unrelated atomic write.
  }
  return undefined;
}

async function published(
  dir: string, id: string, stat: BigIntStats, compare: (fd: fs.FileHandle) => Promise<boolean>
): Promise<boolean> {
  const file = path.join(dir, 'collection-' + id + '.json');
  try {
    const other = await fs.lstat(file, { bigint: true });
    if (!other.isFile() || !other.ino || other.nlink !== 1n || other.size !== stat.size ||
        other.dev !== stat.dev || other.ino === stat.ino) return false;
    return await inspectFile(file, other, compare);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[collection] could not confirm the published receipt');
    }
    return false;
  }
}

export async function inspectReceipt(
  dir: string, file: string, stat: BigIntStats, bindings: Bindings, interrupted = false
): Promise<Inspection | undefined> {
  const title = (record: Pick<Header, 'collectionId' | 'locationId' | 'rootPath'>) =>
    bindings.titles.get(JSON.stringify([record.collectionId, record.locationId, record.rootPath]));
  return inspectFile(file, stat, async (fd) => {
    const size = Number(stat.size);
    const hash = createHash('sha256');
    if (stat.size <= compactReceiptLimit) {
      const bytes = await readAt(fd, 0, Buffer.allocUnsafe(size));
      const text = bytes.toString('utf8');
      let next: CollectionRecovery;
      try {
        next = JSON.parse(text);
      } catch {
        const operationId = readHeader(text.slice(0, 65536))?.operationId;
        return operationId ? { state: 'invalid', operationId, digest: '' } : undefined;
      }
      const id = next?.operationId;
      if (!isOperationId(id) || next.version !== 1 || !next.collectionId || !next.locationId || !next.rootPath) return;
      const before = bindings.records.get(id);
      if (!validRecovery(next, true, CASE_INSENSITIVE_FS) || !path.isAbsolute(next.rootPath) ||
          !knownReceiptFields(next) || (!next.saved && !next.failures.length) || JSON.stringify(next) !== text ||
          (before && !journalProgress(before, next))) {
        return { state: 'invalid', operationId: id, digest: '' };
      }
      const verified = !!before || await published(dir, id, stat, async (other) =>
        bytes.equals(await readAt(other, 0, Buffer.allocUnsafe(size))));
      return { operationId: id, collectionName: title(next), state: verified ? 'verified' : 'unbound',
        digest: hash.update(bytes).digest('hex') };
    }

    // Fixed memory independent of the file length. Full byte equality with
    // a separate, regular published receipt is the only large-file proof.
    const head = (await readAt(fd, 0, Buffer.allocUnsafe(65536))).toString('utf8');
    const header = readHeader(head);
    if (!header) return;
    const id = header.operationId;
    const tail = (await readAt(fd, size - 65536, Buffer.allocUnsafe(65536))).toString('utf8');
    if (!tail.endsWith(']}')) return { state: 'invalid', operationId: id, digest: '' };
    // An array key may sit in the middle of several very large lists or
    // straddle a block boundary. Carry only enough bytes for one key.
    const missing = new Set(['add', 'remove', 'failures', 'indexErrors', 'uncertain'].map((key) => ',"' + key + '":['));
    let carry = '';
    const block = Buffer.allocUnsafe(256 * 1024);
    const copy = Buffer.allocUnsafe(block.length);
    let position = 0;
    async function stream(other?: fs.FileHandle): Promise<boolean> {
      let equal = !!other;
      while (position < size) {
        const length = Math.min(block.length, size - position);
        const bytes = await readAt(fd, position, block.subarray(0, length));
        if (other && equal) equal = bytes.equals(await readAt(other, position, copy.subarray(0, length)));
        if (missing.size) {
          const window = carry + bytes.toString('latin1');
          for (const key of missing) if (window.includes(key)) missing.delete(key);
          carry = window.slice(-16);
        }
        hash.update(bytes);
        position += length;
      }
      return equal;
    }
    const verified = await published(dir, id, stat, stream);
    if (position < size) await stream();
    if (missing.size) return { state: 'invalid', operationId: id, digest: '' };
    return { operationId: id, collectionName: title(header), state: verified ? 'verified' : 'unbound',
      digest: hash.digest('hex') };
  }, interrupted ? sameReceiptPair : sameFile);
}
