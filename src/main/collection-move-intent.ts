import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, promises as fs, readSync, type BigIntStats,
} from 'node:fs';
import path from 'node:path';
import { atomicWriteText } from './atomic-write';
import { genericTemp, receiptTemp, sameDirectory, sameFile } from './collection-receipt-cleanup';

export type MoveDirection = 'isolate' | 'restore';
export type MoveIntent = {
  direction: MoveDirection;
  folder: string;
  name: string;
  identity: string;
  ctime: string;
  /** A new confirmation can share the same source ctime if no link was created. */
  retry?: string;
};
export type StoredMove = { intent: MoveIntent; stat: BigIntStats; file: string };

const isolation = /^\.whale-receipt-([0-9a-f]{32})-[0-9a-f]{32}$/;
export const moveFilePattern = /^\.whale-move-([0-9a-f]{32})-([0-9a-f]{16})[0-9a-f]{16}\.json$/;
const refused = 'Invalid or changed receipt move intent';
// Only an object returned by a successful read may authorize removal.
const parents = new WeakMap<StoredMove, BigIntStats>();

/** A damaged intent can still exclude its source from cleanup. A matching
 * hint never authorizes a move or the removal of any entry. */
export function moveNameHint(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 16);
}

/** A manually resolved pair changes ctime. A later move can proceed even
 * if the previous marker was damaged and must be left untouched. */
export function moveFileName(folder: string, ctime: string, name: string, retry?: string): string {
  const match = typeof folder === 'string' && isolation.exec(folder);
  if (!match || typeof ctime !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(ctime) ||
      (retry !== undefined && (typeof retry !== 'string' || !/^[0-9a-f]{16}$/.test(retry))) ||
      typeof name !== 'string' || (!receiptTemp.test(name) && !genericTemp.test(name))) throw new Error(refused);
  const fields = [folder, ctime, name];
  if (retry) fields.push(retry);
  const key = createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
  return '.whale-move-' + match[1] + '-' + moveNameHint(name) + key + '.json';
}

/** A canonical, closed schema. No receipt content or absolute paths. */
function encode({ direction, folder, name, identity, ctime, retry }: MoveIntent): string {
  if ((direction !== 'isolate' && direction !== 'restore') ||
      typeof identity !== 'string' || !/^[0-9a-f]{64}$/.test(identity)) throw new Error(refused);
  const record = { version: 1, direction, folder, name, identity, ctime, retry };
  const checksum = createHash('sha256').update(JSON.stringify(record)).digest('hex');
  return JSON.stringify({ ...record, checksum });
}

function parentOf(dir: string): BigIntStats {
  if (!path.isAbsolute(dir)) throw new Error(refused);
  const base = lstatSync(dir, { bigint: true });
  if (!base.isDirectory() || !base.ino || !sameDirectory(dir, base)) throw new Error(refused);
  return base;
}

/** Also used in the final synchronous guard just before a link is removed.
 * Bound the read even if another writer grows the file after lstat. */
function readChecked(file: string, stat: BigIntStats, base: BigIntStats): string {
  const check = () => {
    if (!sameDirectory(path.dirname(file), base) ||
        !sameFile(stat, lstatSync(file, { bigint: true }))) throw new Error(refused);
  };
  if (!stat.isFile() || stat.nlink !== 1n || !stat.ino || stat.dev !== base.dev ||
      stat.size <= 0n || stat.size > 512n) throw new Error(refused);
  check();
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!sameFile(stat, fstatSync(fd, { bigint: true }))) throw new Error(refused);
    const bytes = Buffer.alloc(Number(stat.size));
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length ||
        !sameFile(stat, fstatSync(fd, { bigint: true }))) throw new Error(refused);
    check();
    return bytes.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export async function readMove(dir: string, entry: string, dev: bigint): Promise<StoredMove> {
  if (typeof entry !== 'string' || !moveFilePattern.test(entry)) throw new Error(refused);
  const base = parentOf(dir);
  if (base.dev !== dev) throw new Error(refused);
  const file = path.join(dir, entry);
  const stat = await fs.lstat(file, { bigint: true });
  const text = readChecked(file, stat, base);
  let record: MoveIntent;
  try {
    record = JSON.parse(text);
  } catch {
    throw new Error(refused);
  }
  // Re-encoding also rejects unknown versions, duplicate keys and extra fields.
  if (!record || moveFileName(record.folder, record.ctime, record.name, record.retry) !== entry ||
      encode(record) !== text) throw new Error(refused);
  const { direction, folder, name, identity, ctime, retry } = record;
  const intent = Object.freeze({ direction, folder, name, identity, ctime, ...(retry && { retry }) });
  const move = Object.freeze({ intent, stat: Object.freeze(stat), file });
  parents.set(move, base);
  return move;
}

export async function writeMove(dir: string, intent: MoveIntent, check: () => void): Promise<StoredMove> {
  const entry = moveFileName(intent.folder, intent.ctime, intent.name, intent.retry);
  const text = encode(intent);
  const base = parentOf(dir);
  const file = path.join(dir, entry);
  await atomicWriteText(file, text, {
    mode: 0o600,
    beforePublish: () => {
      check();
      if (!sameDirectory(dir, base) || lstatSync(file, { throwIfNoEntry: false })) throw new Error(refused);
    },
  });
  const move = await readMove(dir, entry, base.dev);
  if (!sameDirectory(dir, base) || encode(move.intent) !== text) throw new Error(refused);
  return move;
}

export function assertMoveCurrent(move: StoredMove): void {
  const base = parents.get(move);
  if (!base || readChecked(move.file, move.stat, base) !== encode(move.intent)) throw new Error(refused);
}

export async function removeMove(move: StoredMove, check: () => void): Promise<void> {
  check();
  assertMoveCurrent(move);
  await fs.unlink(move.file);
}
