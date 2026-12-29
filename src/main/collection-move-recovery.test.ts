import assert from 'node:assert/strict';
import { promises as fs, realpathSync, type BigIntStats, type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import type { CollectionRecovery } from '../shared/collection-receipts';
import { moveFilePattern, type MoveDirection } from './collection-move-intent';
import { cleanupCollectionReceiptTemps } from './collection-receipt-cleanup';
import { ReceiptTempReviewer } from './collection-receipt-review';
import { setDriveTypeQueryForTests } from './services/trash-support';

const id = 'a'.repeat(32);
const name = '.whale-collection-' + id + '-99999999-' + 'b'.repeat(32) + '.tmp';
const timestamp = new Date('2025-01-01T00:00:00Z');
let userData: string;
let dir: string;
let original: string;
let raw: string;
let pending: CollectionRecovery;
let initial: BigIntStats;
let lock: boolean;
let trashCalls: number;
const app = { getPath: () => userData, hasSingleInstanceLock: () => lock };
const reviewer = () => new ReceiptTempReviewer(app, async () => { trashCalls++; }, Date.now() + 1000);
const markers = async () => (await fs.readdir(dir)).filter((entry) => moveFilePattern.test(entry));
const missing = (file: string) => assert.rejects(fs.lstat(file), { code: 'ENOENT' });

beforeEach(async () => {
  userData = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-move-'));
  dir = path.join(userData, 'persist');
  await fs.mkdir(dir);
  lock = true;
  trashCalls = 0;
  setDriveTypeQueryForTests(async () => 3);
  const rootPath = path.join(userData, 'photos');
  pending = {
    version: 1, collectionId: 'collection', locationId: 'location', rootPath, saved: 0, operationId: id,
    add: [], remove: [], failures: [], indexErrors: [], uncertain: [path.join(rootPath, 'sample')],
  };
  raw = JSON.stringify({ ...pending, saved: 1, uncertain: [] });
  original = path.join(dir, name);
  await fs.writeFile(original, raw);
  await fs.utimes(original, timestamp, timestamp);
  initial = await fs.lstat(original, { bigint: true });
});

afterEach(async () => {
  setDriveTypeQueryForTests(null);
  await fs.rm(userData, { recursive: true, force: true, maxRetries: 3 });
  assert.equal(trashCalls, 0);
});

async function receipt(file: string, links = 1) {
  const stat = await fs.lstat(file, { bigint: true });
  assert.equal(stat.nlink, BigInt(links));
  assert.equal(stat.dev, initial.dev);
  assert.equal(stat.ino, initial.ino);
  assert.equal(stat.birthtimeNs, initial.birthtimeNs);
  assert.equal(stat.mtimeNs, initial.mtimeNs);
  assert.equal(await fs.readFile(file, 'utf8'), raw);
}

async function prepare(direction: MoveDirection) {
  const service = reviewer();
  if (direction === 'restore') await service.manage((await service.list())[0].token!, 'isolate');
  const [row] = await service.list();
  assert.deepEqual(row.actions, [direction]);
  return { service, token: row.token! };
}

// Keep the real journal, parent directory and file identities at each crash
// boundary. Suppress only the compensating operations a dead process cannot run.
type Phase = 'before link' | 'both links' | 'after unlink';
async function interrupt(t: TestContext, direction: MoveDirection, phase: Phase = 'both links') {
  const { service, token } = await prepare(direction);
  const { link, unlink, rmdir } = fs;
  const stopped = new Error('interrupted move');
  const warn = t.mock.method(console, 'warn', () => undefined);
  const create = t.mock.method(fs, 'link', async (from: PathLike, to: PathLike) => {
    if (phase === 'before link' && String(from).startsWith(dir + path.sep) && path.basename(String(from)) === name) {
      throw stopped;
    }
    return link(from, to);
  });
  const remove = t.mock.method(fs, 'unlink', async (file: PathLike) => {
    const entry = path.basename(String(file));
    if (String(file).startsWith(dir + path.sep) && (moveFilePattern.test(entry) ||
        (phase === 'both links' && entry === name))) throw stopped;
    return unlink(file);
  });
  const clean = t.mock.method(fs, 'rmdir', async (file: PathLike) => {
    if (phase === 'before link' && path.dirname(String(file)) === dir) throw stopped;
    return rmdir(file);
  });
  try {
    await assert.rejects(service.manage(token, direction), stopped);
    assert.equal(create.mock.calls.length, 1);
    const [source, dest] = create.mock.calls[0].arguments.map(String);
    const entries = await markers();
    assert.equal(entries.length, 1);
    const marker = path.join(dir, entries[0]);
    const text = await fs.readFile(marker, 'utf8');
    assert.equal(JSON.parse(text).direction, direction);
    const links = phase === 'both links' ? 2 : 1;
    if (phase === 'after unlink') await missing(source);
    else await receipt(source, links);
    if (phase === 'before link') await missing(dest);
    else await receipt(dest, links);
    return { source, dest, marker, text };
  } finally {
    create.mock.restore();
    remove.mock.restore();
    clean.mock.restore();
    warn.mock.restore();
  }
}

describe('startup recovery of receipt moves', () => {
  for (const direction of ['isolate', 'restore'] as const) {
    for (const phase of ['before link', 'both links', 'after unlink'] as const) {
      it(direction + ' resumes once at the crash boundary "' + phase + '"', async (t) => {
        const { source, dest } = await interrupt(t, direction, phase);
        for (const first of [true, false]) {
          const service = reviewer();
          assert.deepEqual(await service.recover(), new Set(first ? [name] : []));
          await missing(source);
          await receipt(dest);
          assert.deepEqual(await markers(), []);
          const rows = await service.list();
          assert.equal(rows.length, 1);
          assert.deepEqual(rows[0].actions, [direction === 'isolate' ? 'restore' : 'isolate']);
        }
      });
    }

    it(direction + ' never links when intent publication fails', async (t) => {
      const { service, token } = await prepare(direction);
      const { rename } = fs;
      t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
        if (path.dirname(String(to)) === dir && moveFilePattern.test(path.basename(String(to)))) {
          throw new Error('disk full');
        }
        return rename(from, to);
      });
      const create = t.mock.method(fs, 'link');
      await assert.rejects(service.manage(token, direction), /disk full/);
      assert.equal(create.mock.calls.length, 0);
      assert.deepEqual(await markers(), []);
      assert.deepEqual((await service.list())[0].actions, [direction]);
    });

    it(direction + ' does not override a later manual choice after a failed startup unlink', async (t) => {
      const { source, dest, marker, text } = await interrupt(t, direction);
      const service = reviewer();
      const { unlink } = fs;
      const busy = t.mock.method(fs, 'unlink', async (file: PathLike) => {
        if (file === source) throw new Error('busy');
        return unlink(file);
      });
      try {
        await service.recover();
        assert.equal(busy.mock.calls.length, 1);
        assert.equal(busy.mock.calls[0].arguments[0], source);
      } finally {
        busy.mock.restore();
      }
      await receipt(source, 2);
      await receipt(dest, 2);
      assert.equal(await fs.readFile(marker, 'utf8'), text);
      const [row] = await service.list();
      assert.equal(row.state, 'interrupted');
      await service.manage(row.token!, direction === 'isolate' ? 'keepOriginal' : 'keepIsolated');
      await missing(marker);
      await receipt(source);
      await missing(dest);
      assert.deepEqual(await reviewer().recover(), new Set());
      await receipt(source);
      await missing(dest);
    });
  }

  for (const kind of ['valid', 'damaged']) {
    it('protects only the restored receipt from the startup sweep with a ' + kind + ' intent', async (t) => {
      const { marker } = await interrupt(t, 'restore', 'after unlink');
      if (kind === 'damaged') await fs.writeFile(marker, '{');
      const { collectionId, locationId, rootPath } = pending;
      const profile = JSON.stringify({ savedsearches: JSON.stringify({
        collections: [{ id: collectionId, locationId, rootPath }], collectionRecovery: [pending],
      }) });
      await fs.writeFile(path.join(dir, 'persist_whale-root.json'), profile);
      const unrelated = path.join(dir, '.whale-' + 'c'.repeat(32) + '.tmp');
      await fs.writeFile(unrelated, raw);
      const skip = await reviewer().recover();
      assert.ok(skip && skip.has(name));
      await cleanupCollectionReceiptTemps(app, profile, Date.now() + 1000, skip);
      await receipt(original);
      await missing(unrelated);
      if (kind === 'damaged') assert.equal(await fs.readFile(marker, 'utf8'), '{');
    });
  }

  for (const kind of ['missing', 'tampered'] as const) {
    it('requires a manual choice for a ' + kind + ' intent', async (t) => {
      const { source, dest, marker, text } = await interrupt(t, 'isolate');
      const changed = text.replace('"isolate"', '"restore"');
      if (kind === 'missing') await fs.unlink(marker);
      else await fs.writeFile(marker, changed);
      const service = reviewer();
      assert.deepEqual(await service.recover(), new Set(kind === 'missing' ? [] : [name]));
      await receipt(source, 2);
      await receipt(dest, 2);
      const [row] = await service.list();
      assert.equal(row.state, 'interrupted');
      assert.deepEqual(row.actions, ['keepOriginal', 'keepIsolated']);
      await service.manage(row.token!, 'keepOriginal');
      await receipt(source);
      await missing(dest);
      if (kind === 'tampered') assert.equal(await fs.readFile(marker, 'utf8'), changed);
    });
  }

  it('accepts an explicit restore retry after a damaged intent before the first link', async (t) => {
    const { source, dest, marker } = await interrupt(t, 'restore', 'before link');
    await fs.writeFile(marker, '{');
    const service = reviewer();
    await service.recover();
    await receipt(source);
    await missing(dest);
    const [row] = await service.list();
    assert.deepEqual(row.actions, ['restore']);
    await service.manage(row.token!, 'restore');
    await receipt(dest);
    await missing(source);
    assert.equal(await fs.readFile(marker, 'utf8'), '{');
    await reviewer().recover();
    await receipt(dest);
  });

  it('does not remove any name if there is a third link', async (t) => {
    const { source, dest, marker, text } = await interrupt(t, 'restore');
    const foreign = path.join(userData, 'other');
    await fs.link(source, foreign);
    await reviewer().recover();
    for (const file of [source, dest, foreign]) await receipt(file, 3);
    assert.equal(await fs.readFile(marker, 'utf8'), text);
  });

  it('rejects a same-byte replacement pair even with the original timestamp', async (t) => {
    const { source, dest, marker, text } = await interrupt(t, 'isolate');
    const parked = path.join(userData, 'other');
    await fs.rename(source, parked);
    await fs.unlink(dest);
    await fs.writeFile(source, raw);
    await fs.utimes(source, timestamp, timestamp);
    await fs.link(source, dest);
    await reviewer().recover();
    await receipt(parked);
    for (const file of [source, dest]) assert.equal((await fs.lstat(file)).nlink, 2);
    assert.equal(await fs.readFile(marker, 'utf8'), text);
  });

  it('keeps the pending pair without the profile lock and resumes with the lock', async (t) => {
    const { source, dest, marker, text } = await interrupt(t, 'restore');
    lock = false;
    assert.equal(await reviewer().recover(), null);
    await receipt(source, 2);
    await receipt(dest, 2);
    assert.equal(await fs.readFile(marker, 'utf8'), text);
    lock = true;
    await reviewer().recover();
    await missing(source);
    await receipt(dest);
  });
});
