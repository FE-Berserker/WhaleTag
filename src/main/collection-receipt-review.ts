import { app, shell } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, promises as fs, readdirSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ReceiptTempAction, ReceiptTempReview } from '../shared/ipc-types';
import {
  genericTemp, ownerExited, receiptDirectory, receiptTemp, sameDirectory, sameFile, type ReceiptApp,
} from './collection-receipt-cleanup';
import { inspectReceipt, receiptBindings, sameReceiptPair, type Bindings } from './collection-receipt-inspect';
import {
  assertMoveCurrent, moveFileName, moveFilePattern, moveNameHint, readMove, removeMove, writeMove,
  type MoveDirection, type MoveIntent, type StoredMove,
} from './collection-move-intent';
import { canTrashReceipt } from './services/trash-support';

const isolation = /^\.whale-receipt-([0-9a-f]{32})-([0-9a-f]{32})$/;
const refused = 'Receipt file changed or unavailable. Refresh and try again.';
type Location = NonNullable<Awaited<ReturnType<typeof receiptDirectory>>>;
type Context = Location & { bindings: Bindings; trash?: Promise<boolean> };
type Folder = { path: string; stat: BigIntStats };
interface Ticket {
  name: string;
  folder: string;
  fingerprint: string;
  actions: ReceiptTempAction[];
}

function digest(...values: string[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function objectId(stat: BigIntStats): string {
  return `${stat.dev}/${stat.ino}`;
}

function fingerprint(stat: BigIntStats): string {
  return `${objectId(stat)}/${stat.birthtimeNs}/${stat.mtimeNs}/${stat.ctimeNs}/${stat.size}`;
}

/** Adding or dropping a link changes ctime, not the object or its contents. */
function sameObject(a: BigIntStats, b: BigIntStats): boolean {
  return b.isFile() && objectId(a) === objectId(b) && a.birthtimeNs === b.birthtimeNs &&
    a.mtimeNs === b.mtimeNs && a.size === b.size;
}

/** Moving a link updates ctime. The other fields and body must still match
 * across restarts, including for legacy folders without a move intent. */
function isolationName(nonce: string, name: string, stat: BigIntStats, hash: string): string {
  const mark = digest(nonce, name, objectId(stat), String(stat.mtimeNs), hash).slice(0, 32);
  return '.whale-receipt-' + nonce + '-' + mark;
}

function moveIdentity(
  ctx: Location, parent: Folder, name: string, stat: BigIntStats, hash: string,
  direction: MoveDirection, ctime: string
): string {
  return digest(direction, ctime, ctx.dir, objectId(ctx.base), String(ctx.base.birthtimeNs),
    path.basename(parent.path), objectId(parent.stat), String(parent.stat.birthtimeNs),
    name, objectId(stat), String(stat.birthtimeNs), String(stat.mtimeNs), String(stat.size), hash);
}

function absent(file: string): boolean {
  try {
    lstatSync(file);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}

async function folderAt(ctx: Location, folder: string): Promise<Folder> {
  if (!folder) return { path: ctx.dir, stat: ctx.base };
  if (!isolation.test(folder)) throw new Error(refused);
  const target = path.join(ctx.dir, folder);
  const stat = await fs.lstat(target, { bigint: true });
  if (!stat.isDirectory() || !stat.ino || stat.dev !== ctx.base.dev || !sameDirectory(target, stat)) {
    throw new Error(refused);
  }
  return { path: target, stat };
}

/** The renderer gets only one-use capabilities for the last scan. It can
 * supply neither the source path nor the destination of a move. */
export class ReceiptTempReviewer {
  private tickets = new Map<string, Ticket>();
  private readonly restored = new Map<string, string>();
  private readonly cutoff: bigint;
  private queue = Promise.resolve();

  constructor(
    private readonly client: ReceiptApp, private readonly trash: (file: string) => Promise<void>,
    startedAt = performance.timeOrigin
  ) {
    this.cutoff = BigInt(Math.floor(startedAt)) * 1_000_000n;
  }

  // A slow scan must never overwrite capabilities from a newer review.
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async context(action?: ReceiptTempAction): Promise<Context> {
    const location = await receiptDirectory(this.client);
    if (!location) throw new Error(refused);
    // Windows drive discovery can be slow. Re-read all evidence after it.
    const trash = action === 'trash' ? canTrashReceipt(location.dir) : undefined;
    if (trash && !await trash) throw new Error(refused);
    return { ...location, trash, bindings: await receiptBindings(location.dir, location.base.dev) };
  }

  private check(ctx: Location, parent: Folder): void {
    if (!this.client.hasSingleInstanceLock() || this.client.getPath('userData') !== ctx.userData ||
        !sameDirectory(ctx.dir, ctx.base) || !sameDirectory(parent.path, parent.stat)) throw new Error(refused);
  }

  /** The only permissible pair is the exact original basename and the
   * sole entry of its genuine isolation directory. Never follow aliases. */
  private pair(ctx: Location, isolated: Folder, name: string): BigIntStats {
    this.check(ctx, isolated);
    const entries = readdirSync(isolated.path);
    if (isolated.path === ctx.dir || entries.length !== 1 || entries[0] !== name ||
        !readdirSync(ctx.dir).includes(name)) throw new Error(refused);
    const original = lstatSync(path.join(ctx.dir, name), { bigint: true });
    const held = lstatSync(path.join(isolated.path, name), { bigint: true });
    if (original.dev !== ctx.base.dev || !sameReceiptPair(original, held)) throw new Error(refused);
    return original;
  }

  private checkInterrupted(ctx: Location, parent: Folder, name: string, stat: BigIntStats): void {
    const dedicated = receiptTemp.exec(name);
    if ((dedicated && !ownerExited(Number(dedicated[2]))) || parent.stat.birthtimeNs >= this.cutoff ||
        stat.ctimeNs >= this.cutoff || !sameReceiptPair(stat, this.pair(ctx, parent, name))) throw new Error(refused);
  }

  private remember(ctx: Location, file: string, stat: BigIntStats): void {
    if (path.dirname(file) !== ctx.dir) return;
    const now = lstatSync(file, { bigint: true });
    if (now.nlink === 1n && sameObject(stat, now)) this.restored.set(path.basename(file), fingerprint(now));
  }

  private async inspect(ctx: Context, parent: Folder, name: string) {
    const dedicated = receiptTemp.exec(name);
    const folder = parent.path === ctx.dir ? '' : path.basename(parent.path);
    if (!dedicated && !genericTemp.test(name)) return;
    const file = path.join(parent.path, name);
    const stat = await fs.lstat(file, { bigint: true });
    const row: ReceiptTempReview = {
      name, isolated: !!folder, size: Number(stat.size), mtime: Number(stat.mtimeMs),
      state: 'unavailable', actions: [],
    };
    const blocked = () => dedicated ? { row } : undefined;
    const interrupted = !!folder && stat.nlink === 2n;
    if (!stat.isFile() || !stat.ino || (!interrupted && stat.nlink !== 1n) || stat.dev !== ctx.base.dev) return blocked();
    if (dedicated) row.operationId = dedicated[1];
    const active = (dedicated && !ownerExited(Number(dedicated[2]))) ||
      stat.birthtimeNs >= this.cutoff || stat.mtimeNs >= this.cutoff ||
      (!folder && stat.ctimeNs >= this.cutoff && this.restored.get(name) !== fingerprint(stat));
    if (active) {
      row.state = 'active';
      return blocked();
    }
    if (interrupted) this.checkInterrupted(ctx, parent, name, stat);
    const sample = await inspectReceipt(ctx.dir, file, stat, ctx.bindings, interrupted);
    row.state = 'invalid';
    if (!sample) return blocked();
    if (dedicated && dedicated[1] !== sample.operationId) return { row };
    row.operationId = sample.operationId;
    if (sample.state === 'invalid') return { row };
    if (folder && isolationName(isolation.exec(folder)![1], name, stat, sample.digest) !== folder) return { row };
    row.state = interrupted ? 'interrupted' : sample.state;
    if (sample.collectionName) row.collectionName = sample.collectionName;
    if (interrupted) {
      // Startup has already resolved unambiguous intents. Never infer
      // direction from the two links alone.
      this.checkInterrupted(ctx, parent, name, stat);
      row.actions.push('keepOriginal', 'keepIsolated');
    } else if (!folder) row.actions.push('isolate');
    else {
      row.actions.push('restore');
      if (sample.state === 'verified' && await (ctx.trash ??= canTrashReceipt(ctx.dir))) row.actions.push('trash');
    }
    const ticket: Ticket = {
      name, folder, actions: [...row.actions],
      fingerprint: digest(ctx.dir, objectId(ctx.base), objectId(parent.stat), fingerprint(stat),
        sample.digest, sample.state, row.state),
    };
    return { row, ticket, file, stat, hash: sample.digest };
  }

  list(): Promise<ReceiptTempReview[]> {
    return this.serial(() => this.scan());
  }

  private async scan(): Promise<ReceiptTempReview[]> {
    this.tickets.clear();
    const ctx = await this.context();
    const rows: ReceiptTempReview[] = [];
    const tickets = new Map<string, Ticket>();
    for (const entry of await fs.readdir(ctx.dir)) {
      if (!genericTemp.test(entry) && !receiptTemp.test(entry) && !isolation.test(entry)) continue;
      const folder = isolation.test(entry) ? entry : '';
      try {
        const parent = await folderAt(ctx, folder);
        const names = folder ? await fs.readdir(parent.path) : [entry];
        if (names.length !== 1) continue;
        const item = await this.inspect(ctx, parent, names[0]);
        if (!item) continue;
        if ('ticket' in item) {
          item.row.token = randomBytes(16).toString('hex');
          tickets.set(item.row.token, item.ticket);
        }
        rows.push(item.row);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn('[collection] receipt inspection unavailable', entry);
          if (receiptTemp.test(entry)) {
            rows.push({ name: entry, size: 0, mtime: 0, isolated: false, state: 'unavailable', actions: [] });
          }
        }
      }
    }
    this.check(ctx, { path: ctx.dir, stat: ctx.base });
    this.tickets = tickets;
    const pairs = new Set(rows.filter((row) => row.state === 'interrupted').map((row) => row.name));
    return rows.filter((row) => row.isolated || !pairs.has(row.name))
      .sort((a, b) => Number(b.state === 'interrupted') - Number(a.state === 'interrupted') ||
        b.mtime - a.mtime || a.name.localeCompare(b.name));
  }

  /** Run before the ordinary temp sweep. Even completed restores must be
   * excluded from that sweep, including a crash just before marker removal. */
  recover(): Promise<Set<string> | null> {
    return this.serial(async () => {
      this.tickets.clear();
      const skip = new Set<string>();
      const location = await receiptDirectory(this.client).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!location) return null;
      const entries = await fs.readdir(location.dir);
      const markers = entries.filter((entry) => moveFilePattern.test(entry));
      if (!markers.length) return skip;
      const ctx: Context = {
        ...location, bindings: await receiptBindings(location.dir, location.base.dev),
        trash: Promise.resolve(false),
      };
      const pending = new Map<string, StoredMove>();
      const ambiguous = new Set<string>();
      const unreadable = new Set<string>();
      for (const entry of markers) {
        try {
          const move = await readMove(ctx.dir, entry, ctx.base.dev);
          const { name } = move.intent;
          if (skip.has(name)) ambiguous.add(name);
          skip.add(name);
          pending.set(name, move);
        } catch {
          // An untrusted filename hint may only prevent action. Do not
          // let one bad marker disable cleanup of unrelated receipts.
          unreadable.add(moveFilePattern.exec(entry)![2]);
          console.warn('[collection] unreadable move intent retained', entry);
        }
      }
      if (unreadable.size) {
        for (const name of entries) {
          if ((receiptTemp.test(name) || genericTemp.test(name)) && unreadable.has(moveNameHint(name))) {
            skip.add(name);
          }
        }
      }
      for (const [name, move] of pending) {
        if (ambiguous.has(name) || unreadable.has(moveNameHint(name))) continue;
        try {
          await this.resume(ctx, move);
        } catch (error) {
          console.warn('[collection] receipt move requires review', (error as NodeJS.ErrnoException).code);
        }
      }
      return skip;
    });
  }

  private async resume(ctx: Context, move: StoredMove): Promise<void> {
    const { folder, name, direction, identity, ctime } = move.intent;
    const parent = await folderAt(ctx, folder);
    if (parent.stat.birthtimeNs >= this.cutoff || move.stat.birthtimeNs >= this.cutoff ||
        move.stat.ctimeNs >= this.cutoff || move.stat.mtimeNs >= this.cutoff) throw new Error(refused);
    const original = path.join(ctx.dir, name);
    const held = path.join(parent.path, name);
    const [source, dest] = direction === 'isolate' ? [original, held] : [held, original];
    const inFolder = !absent(held);
    const root = { path: ctx.dir, stat: ctx.base };
    const item = await this.inspect(ctx, inFolder ? parent : root, name);
    if (!item || !('ticket' in item)) throw new Error(refused);
    const { stat, file, hash } = item;
    if (stat.ctimeNs >= this.cutoff ||
        isolationName(isolation.exec(folder)![1], name, stat, hash) !== folder ||
        moveIdentity(ctx, parent, name, stat, hash, direction, ctime) !== identity) throw new Error(refused);
    this.check(ctx, parent);
    assertMoveCurrent(move);
    if (stat.nlink === 2n) {
      // The two links were made *after* the intent was committed.
      if (stat.ctimeNs < move.stat.ctimeNs) throw new Error(refused);
      this.checkInterrupted(ctx, parent, name, stat);
      await fs.unlink(source);
      this.remember(ctx, dest, stat);
    } else if (file === source) {
      // No link was published. A rolled-back move changes ctime and
      // must never be repeated as though it had not started.
      if (String(stat.ctimeNs) !== ctime) throw new Error(refused);
      await this.move(ctx, parent, source, dest, stat, move);
    } else {
      // The move finished before the crash. Only the intent remains.
      if (stat.ctimeNs < move.stat.ctimeNs) throw new Error(refused);
    }
    await this.finish(ctx, parent, move, stat);
  }

  manage(token: string, action: ReceiptTempAction): Promise<void> {
    return this.serial(() => this.commit(token, action));
  }

  private async removeEmpty(ctx: Location, parent: Folder): Promise<void> {
    try {
      this.check(ctx, parent);
      await fs.rmdir(parent.path); // Only an empty, verified isolation folder.
    } catch (error) {
      console.warn('[collection] empty receipt isolation directory retained', (error as NodeJS.ErrnoException).code);
    }
  }

  /** A manual decision supersedes any still-valid earlier request for this
   * pair. Retire it first so even another crash cannot replay the old choice.
   * Never discard a damaged, unrelated or replaced record. */
  private async supersede(
    ctx: Location, parent: Folder, name: string, stat: BigIntStats, hash: string
  ): Promise<void> {
    const folder = path.basename(parent.path);
    const nonce = isolation.exec(folder)![1];
    for (const entry of await fs.readdir(ctx.dir)) {
      if (moveFilePattern.exec(entry)?.[1] !== nonce) continue;
      let move: StoredMove;
      try {
        move = await readMove(ctx.dir, entry, ctx.base.dev);
      } catch {
        console.warn('[collection] unverified move record left in place', entry);
        continue;
      }
      const intent = move.intent;
      if (intent.name !== name || intent.folder !== folder ||
          intent.identity !== moveIdentity(ctx, parent, name, stat, hash, intent.direction, intent.ctime)) continue;
      await removeMove(move, () => this.checkInterrupted(ctx, parent, name, stat));
    }
  }

  private checkSource(ctx: Location, folder: Folder, source: string, dest: string, stat: BigIntStats): void {
    this.check(ctx, folder);
    const entries = readdirSync(folder.path);
    const dedicated = receiptTemp.exec(path.basename(source));
    if ((dedicated && !ownerExited(Number(dedicated[2]))) ||
        !sameFile(stat, lstatSync(source, { bigint: true }))) throw new Error(refused);
    if (!absent(dest)) throw Object.assign(new Error(refused), { code: 'EEXIST' });
    if (path.dirname(source) === folder.path
      ? entries.length !== 1 || entries[0] !== path.basename(source)
      : entries.length !== 0) throw new Error(refused);
  }

  private async finish(ctx: Location, parent: Folder, move: StoredMove, stat: BigIntStats): Promise<void> {
    const { name, direction } = move.intent;
    const original = path.join(ctx.dir, name);
    const held = path.join(parent.path, name);
    const [source, dest] = direction === 'isolate' ? [original, held] : [held, original];
    await removeMove(move, () => {
      this.check(ctx, parent);
      const current = lstatSync(dest, { bigint: true });
      if (!absent(source) || current.nlink !== 1n || !sameObject(stat, current) ||
          readdirSync(parent.path).length !== (direction === 'isolate' ? 1 : 0)) throw new Error(refused);
    });
    if (direction === 'restore') await this.removeEmpty(ctx, parent);
    else this.restored.delete(name);
  }

  /** Publish the user's confirmed direction before exposing a second name.
   * A normal failed link or successful rollback cancels the intent. An
   * uncertain result keeps the evidence for the next startup. */
  private async begin(
    ctx: Context, parent: Folder, source: string, dest: string, stat: BigIntStats, hash: string
  ): Promise<void> {
    const name = path.basename(source);
    const direction = path.dirname(source) === ctx.dir ? 'isolate' : 'restore';
    const ctime = String(stat.ctimeNs);
    const identity = moveIdentity(ctx, parent, name, stat, hash, direction, ctime);
    const check = () => this.checkSource(ctx, parent, source, dest, stat);
    check();
    const folder = path.basename(parent.path);
    const request: MoveIntent = { name, folder, direction, identity, ctime };
    const entry = moveFileName(folder, ctime, name);
    const prior = path.join(ctx.dir, entry);
    let move: StoredMove | undefined;
    if (direction === 'restore' && !absent(prior)) {
      // A crash before link() leaves ctime unchanged. Only a fresh user
      // confirmation can retry alongside a damaged record. Never replace it.
      const old = lstatSync(prior, { bigint: true });
      if (old.dev !== ctx.base.dev || !old.ino || old.ctimeNs >= this.cutoff ||
          !old.isFile() || old.nlink !== 1n) throw new Error(refused);
      try {
        move = await readMove(ctx.dir, entry, ctx.base.dev);
      } catch {
        if (!sameFile(old, lstatSync(prior, { bigint: true }))) throw new Error(refused);
        console.warn('[collection] unreadable move intent retained on manual retry', entry);
        request.retry = randomBytes(8).toString('hex');
      }
      if (move && (!sameFile(old, move.stat) || move.intent.direction !== direction ||
          move.intent.identity !== identity || move.intent.folder !== folder ||
          move.intent.name !== name || move.intent.ctime !== ctime)) throw new Error(refused);
    }
    move ??= await writeMove(ctx.dir, request, check);
    try {
      await this.move(ctx, parent, source, dest, stat, move);
    } catch (error) {
      try {
        if (absent(dest)) {
          await removeMove(move, () => {
            this.check(ctx, parent);
            const current = lstatSync(source, { bigint: true });
            if (current.nlink !== 1n || !sameObject(stat, current)) throw new Error(refused);
          });
        }
      } catch {
        console.warn('[collection] pending move retained after failure');
      }
      throw error;
    }
    await this.finish(ctx, parent, move, stat);
  }

  /** Both directions require exclusive link creation. On unsupported
   * volumes an original must never enter an isolation it cannot leave. */
  private async move(
    ctx: Context, isolated: Folder, source: string, dest: string, stat: BigIntStats, move: StoredMove
  ): Promise<void> {
    const name = path.basename(source);
    const pair = () => {
      assertMoveCurrent(move);
      const first = this.pair(ctx, isolated, name);
      if (!sameObject(stat, first)) throw new Error(refused);
      return fingerprint(first);
    };
    this.checkSource(ctx, isolated, source, dest, stat);
    assertMoveCurrent(move);
    await fs.link(source, dest);
    const linked = pair();
    try {
      await fs.unlink(source);
    } catch (error) {
      // Never remove a replacement or the last remaining link. If the
      // pair changed, retain both names for inspection after the failure.
      try {
        if (pair() !== linked) throw new Error(refused);
        await fs.unlink(dest);
        this.remember(ctx, source, stat);
      } catch {
        console.warn('[collection] could not safely roll back receipt move');
      }
      throw error;
    }
    this.remember(ctx, dest, stat);
  }

  private async commit(token: string, action: ReceiptTempAction): Promise<void> {
    const ticket = this.tickets.get(token);
    if (!ticket || !ticket.actions.includes(action)) throw new Error(refused);
    this.tickets.delete(token);
    const ctx = await this.context(action);
    const { folder, name } = ticket;
    const parent = await folderAt(ctx, folder);
    const item = await this.inspect(ctx, parent, name);
    if (!item || !('ticket' in item) || item.ticket.fingerprint !== ticket.fingerprint ||
        !item.ticket.actions.includes(action)) {
      throw new Error(refused);
    }
    const { file, stat, hash } = item;
    if (action === 'keepOriginal' || action === 'keepIsolated') {
      const original = path.join(ctx.dir, name);
      await this.supersede(ctx, parent, name, stat, hash);
      this.checkInterrupted(ctx, parent, name, stat);
      // Both names are already durable. Never create, overwrite or roll
      // back a link here. A failure leaves the outcome for a fresh scan.
      await fs.unlink(action === 'keepOriginal' ? file : original);
      if (action === 'keepOriginal') {
        this.remember(ctx, original, stat);
        await this.removeEmpty(ctx, parent);
      } else this.restored.delete(name);
      return;
    }
    const check = () => {
      this.check(ctx, parent);
      const dedicated = receiptTemp.exec(name);
      if ((folder && readdirSync(parent.path).length !== 1) ||
          (dedicated && !ownerExited(Number(dedicated[2]))) ||
          !sameFile(stat, lstatSync(file, { bigint: true }))) throw new Error(refused);
    };
    if (action === 'isolate') {
      const isolated = isolationName(randomBytes(16).toString('hex'), name, stat, hash);
      check();
      await fs.mkdir(path.join(ctx.dir, isolated), { mode: 0o700 });
      const target = await folderAt(ctx, isolated);
      try {
        check();
        if (readdirSync(target.path).length) throw new Error(refused);
        await this.begin(ctx, target, file, path.join(target.path, name), stat, hash);
      } catch (error) {
        await this.removeEmpty(ctx, target);
        throw error;
      }
      return;
    }
    check();
    if (action === 'trash') {
      await this.trash(file); // No permanent fallback on any failure.
      // Windows restores a recycled file into this exact parent.
      return;
    }
    await this.begin(ctx, parent, file, path.join(ctx.dir, name), stat, hash);
  }
}

const reviewer = new ReceiptTempReviewer(app, (file) => shell.trashItem(file));

export function recoverCollectionReceiptMoves(): Promise<Set<string> | null> {
  return reviewer.recover();
}

export async function listCollectionReceiptTemps(): Promise<ReceiptTempReview[]> {
  try {
    return await reviewer.list();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Receipt review unavailable');
  }
}

export async function manageCollectionReceiptTemp(token: string, action: ReceiptTempAction): Promise<void> {
  try {
    await reviewer.manage(token, action);
  } catch (error) {
    console.warn('[collection] receipt operation refused', (error as NodeJS.ErrnoException).code);
    throw new Error(refused);
  }
}
