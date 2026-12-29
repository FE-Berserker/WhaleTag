import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { promises as fs, realpathSync, type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import type { CollectionRecovery } from '../shared/collection-receipts';
import { cleanupCollectionReceiptTemps } from './collection-receipt-cleanup';
import { ReceiptTempReviewer } from './collection-receipt-review';
import * as trashSupport from './services/trash-support';

const { canTrashReceipt, setDriveTypeQueryForTests } = trashSupport;

const id = 'a'.repeat(32);
const other = 'b'.repeat(32);
let userData: string;
let dir: string;
let formal: string;
let raw: string;
let pending: CollectionRecovery;
let service: ReceiptTempReviewer;
let lock: boolean;
const app = { getPath: () => userData, hasSingleInstanceLock: () => lock };

function name(operation?: string, pid = 99999999): string {
  return '.whale-' + (operation ? 'collection-' + operation + '-' + pid + '-' : '') +
    randomBytes(16).toString('hex') + '.tmp';
}

async function stage(basename: string, body = raw): Promise<string> {
  await fs.writeFile(path.join(dir, basename), body);
  return basename;
}

function profile(known = false): string {
  const { collectionId, locationId, rootPath } = pending;
  return JSON.stringify({ savedsearches: JSON.stringify({
    collections: [{ id: collectionId, name: 'Review', locationId, rootPath }],
    collectionRecovery: known ? [pending] : [],
  }) });
}

function reviewer(trash = async (_file: string) => { throw new Error('no trash'); }) {
  return new ReceiptTempReviewer(app, trash, Date.now() + 1000);
}

async function isolatedDir() {
  const folders = (await fs.readdir(dir)).filter((entry) => entry.startsWith('.whale-receipt-'));
  assert.equal(folders.length, 1);
  return path.join(dir, folders[0]);
}

/** Stop after the real exclusive link but before either unlink, including
 * the rollback attempt. A fresh reviewer has no memory of the direction. */
async function interrupt(t: TestContext, direction: 'isolate' | 'restore', basename = name(id)) {
  const original = path.join(dir, await stage(basename));
  const timestamp = new Date('2025-01-01T00:00:00.000Z');
  await fs.utimes(original, timestamp, timestamp);
  if (direction === 'restore') await service.manage((await service.list())[0].token!, 'isolate');
  const [row] = await service.list();
  const warn = t.mock.method(console, 'warn', () => undefined);
  const pause = t.mock.method(fs, 'unlink', async () => { throw new Error('interrupted'); });
  try {
    await assert.rejects(service.manage(row.token!, direction), /interrupted/);
  } finally {
    pause.mock.restore();
    warn.mock.restore();
  }
  const folder = await isolatedDir();
  const held = path.join(folder, basename);
  const stat = await fs.lstat(original, { bigint: true });
  assert.equal(stat.nlink, 2n);
  assert.equal((await fs.lstat(held, { bigint: true })).ino, stat.ino);
  service = reviewer();
  return { original, folder, held, basename, timestamp, ino: stat.ino };
}

beforeEach(async () => {
  userData = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-review-'));
  dir = path.join(userData, 'persist');
  await fs.mkdir(dir);
  formal = path.join(dir, 'collection-' + id + '.json');
  lock = true;
  setDriveTypeQueryForTests(async () => 3);
  const rootPath = path.join(userData, 'photos');
  pending = {
    version: 1, collectionId: 'collection', locationId: 'location', rootPath, saved: 0, operationId: id,
    add: [], remove: [], failures: [], indexErrors: [], uncertain: [path.join(rootPath, 'sample')],
  };
  raw = JSON.stringify({ ...pending, saved: 1, uncertain: [] });
  await fs.writeFile(path.join(dir, 'persist_whale-root.json'), profile());
  service = reviewer();
});

afterEach(async () => {
  setDriveTypeQueryForTests(null);
  await fs.rm(userData, { recursive: true, force: true, maxRetries: 3 });
});

describe('manual collection receipt review', () => {
  it('offers no path authority for ordinary temps, live writers, links or mismatched operations', async () => {
    const legacy = await stage(name());
    const active = await stage(name(id, process.pid));
    const invalid = await stage(name(other));
    const foreign = await stage(name(id), 'unrelated');
    const link = await stage(name(id));
    await fs.link(path.join(dir, link), path.join(userData, 'other'));
    await stage(name(), 'unrelated');
    await stage('ordinary.tmp');
    await stage('collection-' + other + '.json');
    const rows = await service.list();
    assert.equal(rows.length, 5);
    assert.ok(!JSON.stringify(rows).includes('photos'));
    const byName = new Map(rows.map((row) => [row.name, row]));
    assert.equal(byName.get(legacy)?.state, 'unbound');
    assert.equal(byName.get(legacy)?.collectionName, 'Review');
    assert.deepEqual(byName.get(legacy)?.actions, ['isolate']);
    assert.equal(byName.get(active)?.state, 'active');
    assert.equal(byName.get(link)?.state, 'unavailable');
    for (const entry of [invalid, foreign]) assert.equal(byName.get(entry)?.state, 'invalid');
    assert.ok(rows.filter((row) => row.name !== legacy).every((row) => !row.token && !row.actions.length));
    await assert.rejects(service.manage(path.join(dir, legacy), 'isolate'), /changed/);
    await assert.rejects(service.manage(byName.get(legacy)!.token!, 'trash'), /changed/);
    const current = await new ReceiptTempReviewer(app, async () => {}).list();
    assert.ok(current.every((row) => !row.token && !row.actions.length));
  });

  it('isolates and restores across restart, never overwriting a namesake or admitting a second file', async () => {
    const basename = await stage(name(id));
    const original = path.join(dir, basename);
    const [row] = await service.list();
    await service.manage(row.token!, 'isolate');
    await assert.rejects(service.manage(row.token!, 'isolate'), /changed/);
    await assert.rejects(fs.stat(original), { code: 'ENOENT' });
    const folder = await isolatedDir();
    const isolated = path.join(folder, basename);
    assert.equal(await fs.readFile(isolated, 'utf8'), raw);
    service = reviewer();
    const [backup] = await service.list();
    assert.ok(backup.isolated);
    assert.deepEqual(backup.actions, ['restore']);
    await fs.writeFile(original, 'namesake');
    await assert.rejects(service.manage(backup.token!, 'restore'), { code: 'EEXIST' });
    assert.equal(await fs.readFile(original, 'utf8'), 'namesake');
    assert.equal(await fs.readFile(isolated, 'utf8'), raw);
    await fs.unlink(original);
    const [before] = await service.list();
    await fs.writeFile(path.join(folder, 'foreign'), 'not ours');
    await assert.rejects(service.manage(before.token!, 'restore'), /changed/);
    await fs.unlink(path.join(folder, 'foreign'));
    const [restore] = await service.list();
    await service.manage(restore.token!, 'restore');
    assert.equal(await fs.readFile(original, 'utf8'), raw);
    await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
  });

  it('rejects replaced entries, stale scans, lost locks and a redirected profile', async () => {
    const basename = await stage(name());
    const file = path.join(dir, basename);
    const [[stale], [fresh]] = await Promise.all([service.list(), service.list()]);
    await assert.rejects(service.manage(stale.token!, 'isolate'), /changed/);
    await fs.rename(file, path.join(dir, 'prior'));
    await fs.writeFile(file, raw);
    await assert.rejects(service.manage(fresh.token!, 'isolate'), /changed/);
    const [retry] = await service.list();
    lock = false;
    await assert.rejects(service.manage(retry.token!, 'isolate'), /changed/);
    lock = true;
    const [redirect] = await service.list();
    const moved = path.join(userData, 'moved');
    await fs.rename(dir, moved);
    await fs.symlink(moved, dir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(service.manage(redirect.token!, 'isolate'), /changed/);
    assert.equal(await fs.readFile(file, 'utf8'), raw);
  });

  it('keeps verified evidence after a trash failure and a replaced isolated file never regains authority', async () => {
    await fs.writeFile(path.join(dir, 'persist_whale-root.json.bak'), profile(true));
    const basename = await stage(name());
    const [row] = await service.list();
    assert.equal(row.state, 'verified');
    assert.deepEqual(row.actions, ['isolate']);
    await service.manage(row.token!, 'isolate');
    const [isolated] = await service.list();
    assert.deepEqual(isolated.actions, ['restore', 'trash']);
    await assert.rejects(service.manage(isolated.token!, 'trash'), /no trash/);
    const folder = await isolatedDir();
    const file = path.join(folder, basename);
    assert.equal(await fs.readFile(file, 'utf8'), raw);
    await fs.rename(file, path.join(userData, 'prior'));
    await fs.writeFile(file, raw);
    const [changed] = await reviewer().list();
    assert.equal(changed.state, 'invalid');
    assert.deepEqual(changed.actions, []);
  });

  it('compares large receipts in bounded blocks, including middle array keys and changes away from both ends', async (t) => {
    const basename = name(id);
    const file = path.join(dir, basename);
    const fd = await fs.open(file, 'wx');
    try {
      // Both indexErrors and its preceding comma are far outside the
      // head/tail windows. Split the key across the 256 KiB boundary.
      const prefix = raw.slice(0, raw.indexOf('"failures"')) + '"failures":[{"error":"';
      const close = '"}]';
      const chunk = Buffer.alloc(256 * 1024, 'x');
      await fd.write(prefix);
      for (let i = 0; i < 64; i++) await fd.write(chunk);
      await fd.write(chunk.subarray(Buffer.byteLength(prefix + close) + 4));
      await fd.write(close + ',"indexErrors":[{"error":"');
      for (let i = 0; i < 64; i++) await fd.write(chunk);
      await fd.write('"}],"uncertain":[]}');
    } finally {
      await fd.close();
    }
    const size = (await fs.stat(file)).size;
    assert.ok(size > 32 * 1024 * 1024);
    const open = fs.open;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      if (args[0] === file || args[0] === formal) {
        handle.readFile = () => { throw new Error('must not buffer a whole large receipt'); };
      }
      return handle;
    });
    let trashed: string | undefined;
    service = new ReceiptTempReviewer(app, async (source) => {
      trashed = path.join(userData, 'trash');
      await fs.rename(source, trashed);
    }, Date.now() + 10_000);
    const [large] = await service.list();
    assert.equal(large.state, 'unbound');
    assert.deepEqual(large.actions, ['isolate']);
    await service.manage(large.token!, 'isolate');
    const isolated = path.join(await isolatedDir(), basename);
    const [unbound] = await service.list();
    assert.deepEqual(unbound.actions, ['restore']);
    await fs.copyFile(isolated, formal);
    const [matching] = await service.list();
    assert.equal(matching.state, 'verified');
    const changed = await fs.open(formal, 'r+');
    try { await changed.write(Buffer.from('y'), 0, 1, 5 * 1024 * 1024); } finally { await changed.close(); }
    await assert.rejects(service.manage(matching.token!, 'trash'), /changed/);
    assert.equal(trashed, undefined);
    assert.equal((await fs.stat(isolated)).size, size);
    await fs.copyFile(isolated, formal);
    const [again] = await service.list();
    await service.manage(again.token!, 'trash');
    assert.ok(trashed);
    assert.equal((await fs.stat(trashed)).size, size);
    assert.equal((await fs.stat(formal)).size, size);
    assert.deepEqual(await fs.readdir(path.dirname(isolated)), [], 'keep a real parent for Windows Restore');
    assert.deepEqual(await service.list(), []);
  });

  it('leaves the original in place and no isolation directory on volumes without hard links', async (t) => {
    const basename = await stage(name(id));
    const [row] = await service.list();
    t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); });
    await assert.rejects(service.manage(row.token!, 'isolate'), { code: 'ENOTSUP' });
    assert.ok(!(await fs.readdir(dir)).some((entry) => entry.startsWith('.whale-receipt-')));
    assert.equal(await fs.readFile(path.join(dir, basename), 'utf8'), raw);
  });

  it('rolls back only the newly created link if removing the source fails, in both directions', async (t) => {
    const basename = await stage(name(id));
    const file = path.join(dir, basename);
    const [row] = await service.list();
    const unlink = fs.unlink;
    let blocked = file;
    t.mock.method(fs, 'unlink', async (target: PathLike) => {
      if (target === blocked) throw new Error('busy');
      await unlink(target);
    });
    await assert.rejects(service.manage(row.token!, 'isolate'), /busy/);
    assert.equal((await fs.stat(file)).nlink, 1);
    assert.equal(await fs.readFile(file, 'utf8'), raw);
    assert.ok(!(await fs.readdir(dir)).some((entry) => entry.startsWith('.whale-receipt-')));
    blocked = '';
    const [retry] = await service.list();
    await service.manage(retry.token!, 'isolate');
    blocked = path.join(await isolatedDir(), basename);
    const [restore] = await service.list();
    await assert.rejects(service.manage(restore.token!, 'restore'), /busy/);
    assert.equal((await fs.stat(blocked)).nlink, 1);
    assert.equal(await fs.readFile(blocked, 'utf8'), raw);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  });

  it('never rolls back the last link or removes a replacement after an ambiguous unlink failure', async (t) => {
    const basename = await stage(name(id));
    const file = path.join(dir, basename);
    const [row] = await service.list();
    const unlink = fs.unlink;
    const calls = t.mock.method(fs, 'unlink', async (source: PathLike) => {
      await unlink(source);
      await fs.writeFile(file, 'replacement');
      throw new Error('ambiguous');
    });
    t.mock.method(console, 'warn', () => undefined);
    await assert.rejects(service.manage(row.token!, 'isolate'), /ambiguous/);
    assert.equal(calls.mock.calls.length, 1);
    assert.equal(await fs.readFile(file, 'utf8'), 'replacement');
    assert.equal(await fs.readFile(path.join(await isolatedDir(), basename), 'utf8'), raw);
  });

  it('rechecks the profile after a slow trash availability query', async (t) => {
    const backup = path.join(dir, 'persist_whale-root.json.bak');
    await fs.writeFile(backup, profile(true));
    const basename = await stage(name());
    const [row] = await service.list();
    await service.manage(row.token!, 'isolate');
    const [isolated] = await service.list();
    assert.ok(isolated.actions.includes('trash'));
    t.mock.method(trashSupport, 'canTrashReceipt', async () => {
      await fs.unlink(backup);
      return true;
    });
    await assert.rejects(service.manage(isolated.token!, 'trash'), /changed/);
    assert.equal(await fs.readFile(path.join(await isolatedDir(), basename), 'utf8'), raw);
  });

  it('only offers trash on a positively identified Windows fixed volume', { skip: process.platform !== 'win32' }, async () => {
    for (const type of [null, 0, 2, 4, 5, 6, 3]) {
      setDriveTypeQueryForTests(async () => type);
      assert.equal(await canTrashReceipt(dir), type === 3);
    }
    assert.equal(await canTrashReceipt('\\\\server\\share'), false);
  });
});

describe('interrupted collection receipt moves', () => {
  it('keeps the original after interrupted isolation, with a single priority row and no automatic cleanup', async (t) => {
    const { original, folder, basename, ino } = await interrupt(t, 'isolate');
    const known = profile(true);
    await fs.writeFile(path.join(dir, 'persist_whale-root.json'), known);
    await cleanupCollectionReceiptTemps(app, known, Date.now() + 1000);
    assert.equal((await fs.stat(original)).nlink, 2);
    const active = new ReceiptTempReviewer(app, async () => {});
    assert.ok((await active.list()).every((row) => !row.actions.length), 'a new pair must wait for restart');
    await stage(name());
    const rows = await service.list();
    assert.equal(rows.length, 2);
    const [pair] = rows;
    assert.equal(pair.name, basename);
    assert.equal(pair.state, 'interrupted');
    assert.deepEqual(pair.actions, ['keepOriginal', 'keepIsolated']);
    await assert.rejects(service.manage(pair.token!, 'trash'), /changed/);
    await service.manage(pair.token!, 'keepOriginal');
    await assert.rejects(service.manage(pair.token!, 'keepIsolated'), /changed/);
    const after = await fs.lstat(original, { bigint: true });
    assert.equal(after.ino, ino);
    assert.equal(after.nlink, 1n);
    assert.equal(await fs.readFile(original, 'utf8'), raw);
    await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
    assert.deepEqual((await service.list()).find((row) => row.name === basename)?.actions, ['isolate']);
  });

  it('keeps the isolated link after interrupted restore of an older generic receipt', async (t) => {
    const { original, held, ino } = await interrupt(t, 'restore', name());
    const rows = await service.list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'interrupted');
    await service.manage(rows[0].token!, 'keepIsolated');
    await assert.rejects(fs.stat(original), { code: 'ENOENT' });
    const after = await fs.lstat(held, { bigint: true });
    assert.equal(after.ino, ino);
    assert.equal(after.nlink, 1n);
    assert.equal(await fs.readFile(held, 'utf8'), raw);
    assert.deepEqual((await reviewer().list())[0].actions, ['restore']);
  });

  it('rejects a third link and two links outside the controlled pair, including a same-byte replacement', async (t) => {
    const { original, held } = await interrupt(t, 'isolate');
    const [pair] = await service.list();
    const foreign = path.join(userData, 'foreign');
    await fs.link(held, foreign);
    await assert.rejects(service.manage(pair.token!, 'keepOriginal'), /changed/);
    assert.ok((await service.list()).every((row) => !row.actions.length));
    await fs.unlink(original);
    await fs.writeFile(original, raw);
    assert.ok(!(await service.list()).some((row) => row.state === 'interrupted'));
    assert.equal((await fs.stat(held)).nlink, 2);
    for (const file of [foreign, original, held]) assert.equal(await fs.readFile(file, 'utf8'), raw);
  });

  it('rejects changed content even at identical length and mtime', async (t) => {
    const { original, held, timestamp } = await interrupt(t, 'restore');
    const [pair] = await service.list();
    const changed = raw.replace('"collection"', '"collectioN"');
    assert.notEqual(changed, raw);
    await fs.writeFile(original, changed);
    await fs.utimes(original, timestamp, timestamp);
    await assert.rejects(service.manage(pair.token!, 'keepIsolated'), /changed/);
    assert.ok((await reviewer().list()).every((row) => !row.actions.length));
    assert.equal((await fs.stat(original)).nlink, 2);
    assert.equal(await fs.readFile(held, 'utf8'), changed);
  });

  it('refuses stale confirmations after a rescan, PID reuse or another entry in the isolation directory', async (t) => {
    const { original, folder } = await interrupt(t, 'isolate');
    const [stale] = await service.list();
    const [fresh] = await service.list();
    await assert.rejects(service.manage(stale.token!, 'keepOriginal'), /changed/);
    const alive = t.mock.method(process, 'kill', () => true);
    await assert.rejects(service.manage(fresh.token!, 'keepOriginal'), /changed/);
    assert.ok((await service.list()).every((row) => !row.actions.length));
    alive.mock.restore();
    const [retry] = await service.list();
    await fs.writeFile(path.join(folder, 'extra'), 'foreign');
    await assert.rejects(service.manage(retry.token!, 'keepIsolated'), /changed/);
    assert.ok((await service.list()).every((row) => !row.actions.length));
    assert.equal((await fs.stat(original)).nlink, 2);
  });

  it('keeps both links on an unlink error without a rollback or an automatic second attempt', async (t) => {
    const { held, original } = await interrupt(t, 'restore');
    const [row] = await service.list();
    const fail = t.mock.method(fs, 'unlink', async () => { throw new Error('busy'); });
    await assert.rejects(service.manage(row.token!, 'keepOriginal'), /busy/);
    assert.equal(fail.mock.calls.length, 1);
    assert.equal((await fs.stat(original)).nlink, 2);
    assert.equal(await fs.readFile(held, 'utf8'), raw);
    assert.equal((await reviewer().list())[0].state, 'interrupted');
  });
});
