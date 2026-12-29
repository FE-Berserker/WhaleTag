import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import type { IndexEntry } from '../shared/ipc-types';
import { emptyQuery } from '../shared/search-query';
import { FOLDER_SIDECAR_FILE, META_DIR } from '../shared/whale-meta';
import * as db from './index-db';
import type { IndexWorkerMessage, IndexWorkerResult } from './index-protocol';
import { buildCollectionReport } from './indexer';
import { identityFromStat } from './sidecar-identity';

// Exercise the worker's actual dispatch and write queue under Electron's
// --test runner. Only the utility process message transport is simulated.
const port = new EventEmitter();
before(async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'parentPort');
  Object.defineProperty(process, 'parentPort', {
    configurable: true,
    value: Object.assign(port, {
      postMessage(message: IndexWorkerMessage) {
        if ('reqId' in message) port.emit(message.reqId, message);
      },
    }),
  });
  try {
    await import('./index-worker');
  } finally {
    if (original) Object.defineProperty(process, 'parentPort', original);
    else Reflect.deleteProperty(process, 'parentPort');
  }
});

let sequence = 0;
async function refresh(rootPath: string, paths: string[], collectionOnly: true | 'verify' = true) {
  const reqId = String(++sequence);
  const reply = once(port, reqId);
  port.emit('message', { data: {
    reqId, op: 'index:refreshPaths', arg: { rootPath, paths, collectionOnly },
  } });
  const [response] = await reply;
  if (!response.ok) throw new Error(response.error.message);
  return response.result as Extract<IndexWorkerResult, { op: 'index:refreshPaths' }>['result'];
}

function old(rel: string): IndexEntry {
  return {
    path: rel, name: path.basename(rel), isDir: false, ext: 'old',
    size: 100, mtime: 100, tags: ['previous'],
  };
}

async function fixture(t: TestContext, rows: IndexEntry[]) {
  const root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-legacy-page-'));
  t.after(async () => {
    db.closeDb(root);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await db.ingestFiles(root, rows);
  const execute = (sql: string) => {
    const database = new Database(path.join(root, META_DIR, 'index.db'));
    try { database.exec(sql); } finally { database.close(); }
  };
  return { root, execute };
}

describe('collection-only refreshPaths', () => {
  it('replaces complete snapshots in a pre-identity DB without descending or attaching identities to older rows', async (t) => {
    const dir = 'folder [hidden]';
    const file = 'file [embedded].txt';
    const untouched = [dir + '/old.txt', 'gone/descendant.txt', 'other.txt'];
    const { root, execute } = await fixture(t, [dir, file, 'gone', ...untouched].map(old));
    await fs.mkdir(path.join(root, dir));
    await fs.writeFile(path.join(root, dir, 'new.txt'), 'ignored');
    await fs.writeFile(path.join(root, file), 'new');
    const wsd = path.join(root, META_DIR, FOLDER_SIDECAR_FILE);
    const metadata = JSON.stringify({ files: { [dir]: { tags: ['folder'] }, [file]: { tags: ['verified'] } } });
    await fs.writeFile(wsd, metadata);
    db.closeDb(root);
    execute('ALTER TABLE files DROP COLUMN identity');
    const q = { ...emptyQuery(), tags: ['previous'] };
    assert.equal(db.advancedQueryPage(root, q).entries.length, 6);
    assert.deepEqual(await refresh(root, [dir, file, 'gone', 'other-unindexed.txt']), { count: 2, changed: true });
    const matches = db.advancedQueryPage(root, q);
    assert.deepEqual(matches.entries.map((row) => row.path).sort(), untouched.sort());
    assert.ok(matches.entries.every((row) => !row.identity));
    assert.equal(db.indexStatus(root).count, 5);
    assert.deepEqual(db.queryFiles(root, 'new.txt'), []);
    assert.equal(db.queryFiles(root, 'verified')[0].path, file);
    for (const name of [dir, file]) {
      const stat = await fs.lstat(path.join(root, name), { bigint: true });
      const isDir = name === dir;
      const tags = isDir ? ['folder'] : ['embedded', 'verified'];
      const page = db.advancedQueryPage(root, { ...emptyQuery(), tags });
      assert.deepEqual(page.entries, [{
        name, path: name, isDir, tags, size: isDir ? 0 : 3, ext: isDir ? '' : 'txt',
        identity: identityFromStat(stat), mtime: (await fs.lstat(path.join(root, name))).mtime.getTime(),
      }]);
    }
    assert.equal(await fs.readFile(wsd, 'utf8'), metadata);
    assert.deepEqual(await refresh(root, [dir, file, 'gone']), { count: 0, changed: false });
  });

  it('expires the old cursor, preserves sorted paging and leaves a newer worker snapshot intact', async (t) => {
    const rows = Array.from({ length: 307 }, (_, i) => old(`item-${i.toString().padStart(3, '0')}.txt`));
    const { root, execute } = await fixture(t, rows);
    const paths = rows.slice(300, 303).map((row) => row.path);
    for (const name of paths) await fs.writeFile(path.join(root, name), 'one');
    execute("UPDATE files SET identity = '' WHERE path = 'item-301.txt'");
    const q = emptyQuery();
    const sort = { key: 'size', dir: 'asc' } as const;
    const first = () => db.advancedQueryPage(root, q, '', undefined, sort);
    const cursor = first().nextCursor!;
    const report = await buildCollectionReport(root, paths);
    execute(`UPDATE files SET identity = '${'a'.repeat(64)}', tags = 'newer' WHERE path = 'item-302.txt'`);
    assert.deepEqual(db.ingestCollectionPaths(root, report), { count: 2, changed: true });
    assert.ok(db.advancedQueryPage(root, q, '', cursor, sort).indexChanged);
    const fresh = first();
    assert.deepEqual(fresh.entries.slice(0, 2).map((row) => row.path), paths.slice(0, 2));
    assert.deepEqual(await refresh(root, paths), { count: 0, changed: false });
    const last = db.advancedQueryPage(root, q, '', fresh.nextCursor!, sort);
    assert.ok(!last.hasMore && !last.indexChanged);
    const all = [...fresh.entries, ...last.entries];
    assert.deepEqual(all.map((row) => row.path).sort(), rows.map((row) => row.path));
    const newer = all.find((row) => row.path === paths[2])!;
    assert.equal(newer.identity, 'a'.repeat(64));
    assert.deepEqual(newer.tags, ['newer']);
    await fs.rm(path.join(root, paths[2]));
    assert.deepEqual(db.ingestCollectionPaths(root, await buildCollectionReport(root, paths)), {
      count: 0, changed: false,
    });
    assert.equal(db.indexStatus(root).count, rows.length);
  });

  it('rejects blanket or oversized requests, reports conflicts once per path and does not create a missing index', async (t) => {
    const paths = ['a.txt', 'b.txt', 'unreadable/b.txt', '../escape.txt'];
    const { root } = await fixture(t, paths.map(old));
    await fs.writeFile(path.join(root, 'a.txt'), 'replacement');
    await fs.writeFile(path.join(root, 'b.txt'), 'healthy');
    await fs.mkdir(path.join(root, 'unreadable', META_DIR), { recursive: true });
    await fs.writeFile(path.join(root, 'unreadable', 'b.txt'), 'corrupt sidecar');
    await fs.writeFile(path.join(root, 'unreadable', META_DIR, FOLDER_SIDECAR_FILE), '{');
    await fs.writeFile(path.join(root, META_DIR, FOLDER_SIDECAR_FILE), JSON.stringify({
      files: { 'a.txt': { tags: ['old'] } }, identities: { 'a.txt': '0'.repeat(64) },
    }));
    await assert.rejects(refresh(root, ['']), /Invalid collection page/);
    await assert.rejects(refresh(root, Array(301).fill('a.txt')), /Invalid collection page/);
    const conflict = { incomplete: true, conflicts: ['a.txt'] };
    assert.deepEqual(await refresh(root, [...paths, 'a.txt']), { count: 1, changed: true, ...conflict });
    assert.deepEqual(await refresh(root, paths), { count: 0, changed: false, ...conflict });
    assert.deepEqual(db.advancedQueryPage(root, emptyQuery()).entries.filter((row) => row.identity)
      .map((row) => row.path), ['b.txt']);
    const empty = path.join(root, 'offline');
    await fs.mkdir(empty);
    assert.deepEqual(await refresh(empty, ['b.txt']), { count: 0, changed: false });
    assert.deepEqual(await fs.readdir(empty), []);
  });
});

describe('collection verification refreshPaths', () => {
  it('updates exact identified rows after a tag clear without descending or migrating legacy tags', async (t) => {
    const paths = ['folder', 'clear/file.txt', 'legacy/file.txt'];
    const untouched = ['folder/old.txt', 'other.txt'];
    const { root } = await fixture(t, [...paths, ...untouched].map(old));
    await fs.mkdir(path.join(root, 'folder'));
    await fs.writeFile(path.join(root, 'folder', 'new.txt'), 'not requested');
    for (const dir of ['clear', 'legacy']) {
      await fs.mkdir(path.join(root, dir, META_DIR), { recursive: true });
      await fs.writeFile(path.join(root, dir, 'file.txt'), 'contents');
    }
    const rootMeta = path.join(root, META_DIR, FOLDER_SIDECAR_FILE);
    const clearMeta = path.join(root, 'clear', META_DIR, FOLDER_SIDECAR_FILE);
    const legacy = path.join(root, 'legacy', META_DIR, 'file.txt.json');
    const prior = { tags: ['pending'] };
    await fs.writeFile(rootMeta, JSON.stringify({ files: { folder: prior } }));
    await fs.writeFile(clearMeta, JSON.stringify({ files: { 'file.txt': prior } }));
    await fs.writeFile(legacy, JSON.stringify(prior));
    assert.deepEqual(await refresh(root, paths), { count: 3, changed: true });
    const previous = db.advancedQueryPage(root, { ...emptyQuery(), tags: ['pending'] }).entries;
    assert.equal(previous.length, 3);
    assert.ok(previous.every((entry) => entry.identity));

    // The clear leaves only commit evidence. Even a retained legacy file
    // must not revive the tag, and the worker must not rewrite either file.
    const tombstone = JSON.stringify({ version: 1, files: {}, collectionCommits: { ['a'.repeat(64)]: 'b'.repeat(64) } });
    const retained = path.join(root, 'clear', META_DIR, 'file.txt.json');
    const coordinates = JSON.stringify({ tags: ['checked'], lat: 1, lng: 2 });
    await fs.writeFile(clearMeta, tombstone);
    await fs.writeFile(retained, JSON.stringify(prior));
    await fs.writeFile(legacy, coordinates);
    await fs.writeFile(rootMeta, JSON.stringify({ files: { folder: { tags: ['done'] } } }));
    assert.deepEqual(await refresh(root, paths), { count: 0, changed: false });
    assert.deepEqual(await refresh(root, paths, 'verify'), { count: 3, incomplete: false });
    const current = new Map(db.advancedQueryPage(root, emptyQuery()).entries.map((e) => [e.path, e]));
    assert.equal(current.size, 5);
    for (const { path: rel, identity } of previous) assert.equal(current.get(rel)?.identity, identity);
    assert.deepEqual(current.get('folder')?.tags, ['done']);
    assert.deepEqual(current.get('clear/file.txt')?.tags, []);
    assert.deepEqual(current.get('legacy/file.txt')?.tags, ['checked', 'geo:1.000000,2.000000']);
    for (const rel of untouched) assert.deepEqual(current.get(rel), old(rel));
    assert.deepEqual(db.queryFiles(root, 'pending'), []);
    assert.equal(await fs.readFile(clearMeta, 'utf8'), tombstone);
    assert.equal(await fs.readFile(retained, 'utf8'), JSON.stringify(prior));
    assert.equal(await fs.readFile(legacy, 'utf8'), coordinates);
    assert.deepEqual(await fs.readdir(path.dirname(legacy)), ['file.txt.json']);
  });

  it('reports partial coverage without purging missing, linked or disputed folders and descendants', async (t) => {
    const refused = ['missing', 'linked', 'disputed'];
    const keep = refused.flatMap((rel) => [rel, rel + '/child.txt']);
    const { root } = await fixture(t, [...keep, 'ok.txt'].map((rel) => ({
      ...old(rel), identity: 'c'.repeat(64), isDir: refused.includes(rel),
    })));
    const before = db.advancedQueryPage(root, emptyQuery()).entries.filter((row) => keep.includes(row.path));
    const target = path.join(root, 'disputed');
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'child.txt'), 'ignored');
    await fs.symlink(target, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.writeFile(path.join(root, 'ok.txt'), 'real');
    await fs.writeFile(path.join(root, META_DIR, FOLDER_SIDECAR_FILE), JSON.stringify({
      files: { disputed: { tags: ['foreign'] }, 'ok.txt': { tags: ['done'] } },
      identities: { disputed: '0'.repeat(64) },
    }));
    assert.deepEqual(await refresh(root, [...refused, 'linked/child.txt', '../escape', 'ok.txt'], 'verify'), {
      count: 1, incomplete: true, refreshed: ['ok.txt'],
    });
    const after = db.advancedQueryPage(root, emptyQuery()).entries;
    assert.deepEqual(after.filter((row) => keep.includes(row.path)), before);
    assert.deepEqual(after.find((row) => row.path === 'ok.txt')?.tags, ['done']);
    assert.equal(db.indexStatus(root).count, keep.length + 1);
  });

  it('refuses blanket, empty or oversized verifications and never opens a missing database', async (t) => {
    const { root } = await fixture(t, [old('keep.txt')]);
    for (const paths of [[], [''], Array(301).fill('file.txt')]) {
      await assert.rejects(refresh(root, paths, 'verify'), /Invalid verification paths/);
    }
    assert.equal(db.indexStatus(root).count, 1);
    const empty = path.join(root, 'offline');
    await fs.mkdir(empty);
    await fs.writeFile(path.join(empty, 'file.txt'), 'valid candidate');
    await assert.rejects(refresh(empty, ['file.txt'], 'verify'), /index is missing/);
    assert.deepEqual(await fs.readdir(empty), ['file.txt']);
  });
});
