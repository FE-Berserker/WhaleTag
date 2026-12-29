import assert from 'node:assert/strict';
import { existsSync, promises as fs, realpathSync, type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { CollectionTagEdit, CollectionTagResult } from '../shared/ipc-types';
import { mergeTags } from '../shared/tags';
import { setAllowedRoots, setReadOnlyRoots } from './allowed-roots';
import {
  canEditCollection, collectionBackfillPaths, CollectionTagProgressError, editCollectionTags, refreshCollectionIndex,
  reviewCollectionTags, verifyCollectionTags,
} from './collection-tags';
import * as worker from './index-worker-host';
import { readSidecar, writeSidecar } from './sidecar';
import { entryIdentity } from './sidecar-identity';
import { isLocalWindowsDrive, setDriveTypeQueryForTests } from './services/trash-support';
import * as config from './win-share/config';
import { shareDescriptorPath } from './win-share/board';

let base: string;
let root: string;
let other: string;
let shared: string[];
let refreshed: string[][];
let mode: 'ok' | 'incomplete' | 'partial' | 'error';

async function item(name: string, stored: string[] = [], isDir = false): Promise<CollectionTagEdit> {
  const filePath = path.join(root, name);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  if (isDir) await fs.mkdir(filePath);
  else await fs.writeFile(filePath, 'abc');
  if (stored.length) await writeSidecar(filePath, { tags: stored, description: 'keep' });
  const stat = await fs.stat(filePath);
  const identity = await entryIdentity(path.dirname(filePath), path.basename(filePath));
  assert.ok(identity);
  return { filePath, identity, tags: isDir ? stored : mergeTags(path.basename(filePath), stored),
    size: isDir ? 0 : stat.size, mtime: stat.mtime.getTime(), isDir, add: ['done'], remove: [] };
}

beforeEach(async () => {
  shared = [];
  refreshed = [];
  mode = 'ok';
  setDriveTypeQueryForTests(async () => 3);
  mock.method(config, 'getWinShareConfig', () => ({
    users: [], shares: shared.map((folderPath) => ({ folderPath, shareName: 'test', users: [] })),
  }));
  mock.method(worker, 'request', async (op: string, args: { paths: string[] }) => {
    assert.equal(op, 'index:refreshPaths');
    refreshed.push(args.paths);
    if (mode === 'error') throw new Error('index worker offline');
    if (mode === 'partial') return { count: 1, incomplete: true, refreshed: [args.paths[1]] };
    return { count: args.paths.length, incomplete: mode === 'incomplete' };
  });
  base = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-collection-'));
  root = path.join(base, 'root');
  other = path.join(base, 'other');
  await fs.mkdir(path.join(root, '.whale'), { recursive: true });
  await fs.mkdir(other);
  await fs.writeFile(path.join(root, '.whale', 'index.db'), 'placeholder');
  setAllowedRoots([root, other]);
});

afterEach(async () => {
  mock.restoreAll();
  setReadOnlyRoots([]);
  setAllowedRoots([]);
  setDriveTypeQueryForTests(null);
  await fs.rm(base, { recursive: true, force: true });
});

describe('collection tag writes', () => {
  const operationId = 'b'.repeat(32);
  const proof = (entry: CollectionTagEdit) => ({
    filePath: entry.filePath, identity: entry.identity!, operationId,
  });

  it('confirms only the bound operation, including removal of the final tag, and never replays it', async () => {
    const a = await item('A/same.txt', ['only']);
    const b = await item('B/same.txt', ['done']);
    const c = await item('C/same.txt');
    const remove = { ...a, add: [], remove: ['only'] };
    await editCollectionTags(root, [remove, c], [], undefined, operationId);
    refreshed = [];
    const found = await verifyCollectionTags(root, [proof(a), proof(b), proof(c)], []);
    assert.deepEqual(found, { confirmed: [a.filePath, c.filePath], indexErrors: [] });
    assert.deepEqual(refreshed, [['A/same.txt', 'C/same.txt']]);
    assert.deepEqual(await verifyCollectionTags(root, [
      { ...proof(a), identity: '1'.repeat(64) }, { ...proof(c), operationId: '1'.repeat(32) },
    ], []), { confirmed: [], indexErrors: [] });
    assert.equal(refreshed.length, 1);
  });

  it('keeps a successful commit when the index is unavailable, then verifies the index only', async () => {
    const a = await item('a.txt');
    const b = await item('b.txt');
    await editCollectionTags(root, [a, b], [], undefined, operationId);
    mode = 'error';
    const report = await verifyCollectionTags(root, [proof(a)], [b.filePath]);
    assert.deepEqual(report.confirmed, [a.filePath]);
    assert.deepEqual(report.indexErrors.map((row) => row.filePath), [b.filePath, a.filePath]);
    mode = 'ok';
    assert.deepEqual(await verifyCollectionTags(root, [], [a.filePath, b.filePath]), {
      confirmed: [], indexErrors: [],
    });
  });

  it('only keeps the affected path pending after a partial startup index refresh', async () => {
    const a = await item('A/same.txt');
    const b = await item('B/same.txt');
    await editCollectionTags(root, [a, b], [], undefined, operationId);
    mode = 'partial';
    const report = await verifyCollectionTags(root, [proof(a)], [b.filePath]);
    assert.deepEqual(report.confirmed, [a.filePath]);
    assert.deepEqual(report.indexErrors.map((row) => row.filePath), [b.filePath]);
    mode = 'incomplete';
    const unknown = await verifyCollectionTags(root, [], [a.filePath, b.filePath]);
    assert.deepEqual(unknown.indexErrors.map((row) => row.filePath), [a.filePath, b.filePath]);
  });

  it('isolates unavailable directories and refuses replacements, read-only and forged paths', async () => {
    const a = await item('A/item.txt');
    const b = await item('B/item.txt');
    const c = await item('C/item.txt');
    const d = await item('D/item.txt');
    const rows = [a, b, c, d];
    await editCollectionTags(root, rows, [], undefined, operationId);
    await fs.rename(a.filePath, path.join(root, 'original.txt'));
    await fs.writeFile(a.filePath, 'abc');
    await fs.writeFile(path.join(root, 'B', '.whale', 'wsd.json'), '{broken');
    setReadOnlyRoots([path.join(root, 'C')]);
    refreshed = [];
    assert.deepEqual(await verifyCollectionTags(root, rows.map(proof), []), {
      confirmed: [d.filePath], indexErrors: [],
    });
    assert.deepEqual(refreshed, [['D/item.txt']]);
    await assert.rejects(verifyCollectionTags(root, [proof(d)], [d.filePath]), /Duplicate/);
    await assert.rejects(verifyCollectionTags(root, [{ ...proof(d), operationId: 'bad' }], []), /Invalid/);
    await assert.rejects(verifyCollectionTags(root, [{ ...proof(d), filePath: path.join(other, 'd') }], []), /invalid/);
    setReadOnlyRoots([root]);
    await assert.rejects(verifyCollectionTags(root, [proof(d)], []), /read-only/);
    assert.equal(refreshed.length, 1);
  });
  it('reviews current effective tags by full path, without accessing the index or rewriting metadata', async () => {
    const a = await item('A/same [embedded].txt', ['original']);
    const b = await item('B/same [embedded].txt');
    const folder = await item('folder [not-a-tag]', [], true);
    await writeSidecar(a.filePath, { tags: ['new'] });
    const stored = path.join(root, 'A', '.whale', 'wsd.json');
    const snapshot = await fs.readFile(stored);
    const originalTime = (await fs.stat(stored, { bigint: true })).mtimeNs;
    const result = await reviewCollectionTags(root, [folder.filePath, b.filePath, a.filePath]);
    assert.deepEqual(result, [folder, b, a].map(({ filePath, identity, size, mtime, isDir, tags }) => ({
      filePath, identity, size, mtime, isDir,
      tags: filePath === a.filePath ? mergeTags(path.basename(filePath), ['new']) : tags,
    })));
    assert.deepEqual(await fs.readFile(stored), snapshot);
    assert.equal((await fs.stat(stored, { bigint: true })).mtimeNs, originalTime);
    assert.equal(existsSync(path.join(root, 'B', '.whale')), false);
    assert.deepEqual(refreshed, []);
  });

  it('separates missing, disputed and inaccessible paths from genuinely empty tags during review', async () => {
    const changed = await item('A/old.txt', ['keep']);
    const broken = await item('B/file.txt', ['keep']);
    const good = await item('C/file.txt');
    const denied = await item('D/file.txt');
    await fs.rename(changed.filePath, path.join(root, 'moved.txt'));
    await fs.writeFile(changed.filePath, 'abc');
    await fs.writeFile(path.join(root, 'B', '.whale', 'wsd.json'), '{broken');
    setReadOnlyRoots([path.join(root, 'D')]);
    const missing = path.join(root, 'A', 'missing.txt');
    const result = await reviewCollectionTags(root, [
      missing, changed.filePath, broken.filePath, denied.filePath, good.filePath,
    ]);
    assert.deepEqual(result.slice(0, 4), [
      { filePath: missing, error: 'missing' },
      { filePath: changed.filePath, error: 'conflict' },
      { filePath: broken.filePath, error: 'unavailable' },
      { filePath: denied.filePath, error: 'unavailable' },
    ]);
    assert.ok('tags' in result[4] && result[4].tags.length === 0);
    assert.deepEqual(refreshed, []);
  });

  it('bounds manual reviews to one page and refuses untrusted and shared paths', async () => {
    const { filePath } = await item('good.txt');
    for (const paths of [[], Array(21).fill(filePath), [filePath, filePath], [path.join(other, 'out')],
      [path.join(root, '.whale', 'index.db')], [root + path.sep + '..' + path.sep + 'out']]) {
      await assert.rejects(reviewCollectionTags(root, paths), /Invalid|Duplicate|invalid/);
    }
    shared = [root];
    await assert.rejects(reviewCollectionTags(root, [filePath]), /shared/);
    shared = [];
    setReadOnlyRoots([root]);
    await assert.rejects(reviewCollectionTags(root, [filePath]), /read-only/);
  });

  it('requires an exact local writable binding, even if display-time checks passed', async () => {
    const edit = await item('a.txt');
    assert.equal(await canEditCollection(root), true);
    assert.equal(await canEditCollection(base), false);
    assert.equal(await canEditCollection('\\\\server\\share'), false);
    setReadOnlyRoots([root]);
    assert.equal(await canEditCollection(root), false);
    assert.match(JSON.stringify(await editCollectionTags(root, [edit], [])), /read-only/);
    setReadOnlyRoots([]);
    for (const folder of [root, base, path.join(root, 'published')]) {
      shared = [folder];
      assert.equal(await canEditCollection(root), false);
      assert.match(JSON.stringify(await editCollectionTags(root, [edit], [])), /shared/);
    }
    shared = [];
    setAllowedRoots([other]);
    assert.match(JSON.stringify(await editCollectionTags(root, [edit], [])), /registered/);
    assert.equal(existsSync(path.join(root, '.whale', 'wsd.json')), false);
  });

  it('rejects mapped, unknown and UNC drives and rechecks remapped letters', async () => {
    const answers = [3, 4, null];
    let calls = 0;
    setDriveTypeQueryForTests(async () => { calls++; return answers.shift() ?? null; });
    assert.equal(await isLocalWindowsDrive('\\\\server\\share'), false);
    assert.equal(await isLocalWindowsDrive('\\\\?\\E:\\photos'), false);
    assert.equal(calls, 0);
    assert.equal(await isLocalWindowsDrive('E:\\photos'), true);
    assert.equal(await isLocalWindowsDrive('E:\\photos'), false);
    assert.equal(await isLocalWindowsDrive('E:\\photos'), false);
    assert.equal(calls, 3);
  });

  it('never crosses registered locations, nested read-only folders, junctions or share markers', async () => {
    const valid = await item('a.txt');
    const blocked = await item('locked/same.txt');
    const flagged = await item('shared/same.txt');
    await fs.mkdir(path.join(root, 'shared', '.whale'));
    await fs.writeFile(shareDescriptorPath(path.dirname(flagged.filePath)), '{}');
    const alias = path.join(root, 'alias');
    await fs.symlink(other, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const outside = path.join(other, 'same.txt');
    await fs.writeFile(outside, 'abc');
    const stamp = (await fs.stat(outside)).mtime.getTime();
    const nested = await item('nested', [], true);
    setAllowedRoots([root, other, nested.filePath]);
    setReadOnlyRoots([path.dirname(blocked.filePath)]);
    const wrong = [outside, path.join(alias, 'same.txt'), path.join(root, '.whale', 'index.db'), root];
    const refused = [...wrong.map((filePath) => ({ ...valid, filePath, mtime: stamp })), blocked, flagged, nested];
    const results = await editCollectionTags(root, [...refused, valid], []);
    assert.ok(results.slice(0, -1).every((r) => 'error' in r));
    assert.deepEqual(results.at(-1), { filePath: valid.filePath, tags: ['done'] });
    assert.deepEqual(refreshed, [['a.txt']]);
    assert.ok(!existsSync(path.join(other, '.whale')));
    assert.ok(!existsSync(path.join(root, 'locked', '.whale')));
    await assert.rejects(refreshCollectionIndex(root, [outside]), /invalid collection path/);
    assert.equal(refreshed.length, 1);
  });

  it('upgrades only selected tags and retains same-name paths, embedded tags and descriptions', async (t) => {
    const a = await item('A/same[idea].jpg', ['pending', 'first']);
    const b = await item('B/same[idea].jpg', ['pending', 'second']);
    const c = await item('B/folder[idea]', ['pending'], true);
    const renames = t.mock.method(fs, 'rename');
    const edits = [b, a, c];
    const saved = await editCollectionTags(root, edits, ['pending', 'done']);
    assert.deepEqual(saved, [
      { filePath: b.filePath, tags: ['second', 'done'] },
      { filePath: a.filePath, tags: ['first', 'done'] },
      { filePath: c.filePath, tags: ['done'] },
    ]);
    assert.deepEqual(await readSidecar(b.filePath), { tags: ['second', 'done'], description: 'keep' });
    assert.deepEqual(refreshed, [['B/same[idea].jpg', 'A/same[idea].jpg', 'B/folder[idea]']]);
    const commits = renames.mock.calls.filter(({ arguments: [, to] }) => path.basename(String(to)) === 'wsd.json');
    assert.equal(commits.length, 2);
  });

  it('reports each directory after commit or failure and awaits the receipts before indexing', async () => {
    const a = await item('A/success.txt');
    const b = await item('B/denied.txt');
    const c = await item('A/missing.txt');
    await fs.unlink(c.filePath);
    setReadOnlyRoots([path.dirname(b.filePath)]);
    mode = 'error';
    const receipts: CollectionTagResult[][] = [];
    const final = await editCollectionTags(root, [a, b, c], [], async (batch) => {
      if (batch.some((result) => 'tags' in result)) {
        assert.deepEqual(await readSidecar(a.filePath), { tags: ['done'] });
        assert.ok(!existsSync(path.join(root, 'A', '.whale', 'wsd.lock')));
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(refreshed, []);
      receipts.push(batch);
    });
    assert.equal(receipts.length, 2);
    const saved = { filePath: a.filePath, tags: ['done'] };
    assert.deepEqual(final[0], { ...saved, indexError: 'index worker offline' });
    assert.ok('error' in final[1] && final[1].identity === b.identity);
    assert.ok('error' in final[2] && final[2].identity === c.identity);
    assert.deepEqual(receipts.find((r) => r.length === 2), [saved, final[2]]);
    assert.deepEqual(receipts.find((r) => r.length === 1), [final[1]]);
    assert.deepEqual(refreshed, [['A/success.txt']]);
  });

  it('keeps every result when receipt persistence fails and never retries a committed write', async () => {
    // More directories than the worker count. A rejection must not abort the queue.
    const edits = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map((dir) => item(dir + '/x')));
    const failure = new Error('journal offline');
    const seen = new Set<string>();
    const expected = edits.map(({ filePath }) => ({ filePath, tags: ['done'] }));
    await assert.rejects(editCollectionTags(root, edits, [], async ([result]) => {
      seen.add(result.filePath);
      if ('tags' in result) result.tags.push('callback-only');
      if (seen.size === 1) throw failure;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }), (error: unknown) => {
      assert.ok(error instanceof CollectionTagProgressError);
      assert.deepEqual(error.errors, [failure]);
      assert.deepEqual(error.results, expected);
      return true;
    });
    assert.deepEqual(seen, new Set(edits.map((edit) => edit.filePath)));
    assert.deepEqual(refreshed, [['A/x', 'B/x', 'C/x', 'D/x', 'E/x', 'F/x']]);
    for (const { filePath } of edits) assert.deepEqual(await readSidecar(filePath), { tags: ['done'] });
  });

  it('reports preflight refusals without writing or losing the original identity', async () => {
    const edit = await item('x');
    const missing = { ...edit, identity: undefined };
    const receipts: CollectionTagResult[] = [];
    const report = async (batch: CollectionTagResult[]) => { receipts.push(...batch); };
    const first = await editCollectionTags(root, [missing], [], report);
    setReadOnlyRoots([root]);
    const second = await editCollectionTags(root, [edit], [], report);
    assert.deepEqual(receipts, [...first, ...second]);
    assert.ok('error' in first[0] && !first[0].identity);
    assert.ok('error' in second[0] && second[0].identity === edit.identity);
    assert.deepEqual(refreshed, []);
    assert.equal(await readSidecar(edit.filePath), null);
  });

  it('rejects changed, vanished and stale-tagged files independently and allows a failed-only retry', async () => {
    const [a, b, c, d, e] = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((name) => item(name))
    );
    await fs.writeFile(b.filePath, 'changed');
    await writeSidecar(c.filePath, { tags: ['new'] });
    await fs.unlink(d.filePath);
    const results = await editCollectionTags(root, [a, b, c, d, { ...e, mtime: e.mtime - 1 }], []);
    assert.deepEqual(results[0], { filePath: a.filePath, tags: ['done'] });
    assert.ok(results.slice(1).every((r) => 'error' in r));
    assert.deepEqual(refreshed, [['a']]);
    assert.deepEqual(await readSidecar(c.filePath), { tags: ['new'] });
    assert.deepEqual(await editCollectionTags(root, [e], []), [{ filePath: e.filePath, tags: ['done'] }]);
    assert.deepEqual(refreshed, [['a'], ['e']]);
  });

  it('refuses a same-name replacement before the first submission and a missing index ID, per path', async () => {
    const old = await item('first.txt');
    const legacy = await item('legacy.txt');
    const good = await item('good.txt');
    const time = new Date('2026-01-01T12:30:00.000Z');
    await fs.utimes(old.filePath, time, time);
    old.mtime = time.getTime();
    await fs.rename(old.filePath, path.join(other, 'old.txt'));
    await fs.writeFile(old.filePath, 'xyz');
    await fs.utimes(old.filePath, time, time);
    const [replaced, unknown, success] = await editCollectionTags(
      root, [old, { ...legacy, identity: undefined }, good], []
    );
    assert.ok('error' in replaced && replaced.identity === old.identity);
    assert.match(replaced.error, /replaced/);
    assert.ok('error' in unknown && !unknown.identity);
    assert.match(unknown.error, /index/i);
    assert.deepEqual(success, { filePath: good.filePath, tags: ['done'] });
    assert.deepEqual(refreshed, [['good.txt']]);
    assert.equal(await readSidecar(old.filePath), null);
    assert.equal(await readSidecar(legacy.filePath), null);
    const [retry] = await editCollectionTags(root, [old], []);
    assert.ok('error' in retry && retry.identity === old.identity);
  });

  it('rejects residual sidecar ownership even after reindexing a replacement with no sibling', async () => {
    const old = await item('pending.txt', ['review']);
    await fs.rename(old.filePath, path.join(other, 'moved.txt'));
    const replacement = await item('pending.txt');
    replacement.tags = old.tags;
    const target = path.join(root, '.whale', 'wsd.json');
    const original = await fs.readFile(target, 'utf8');
    const [failed] = await editCollectionTags(root, [replacement], []);
    assert.ok('error' in failed && failed.identity === replacement.identity);
    assert.match(failed.error, /ownership/);
    assert.equal(await fs.readFile(target, 'utf8'), original);
    assert.deepEqual(refreshed, []);
    // An explicit directory edit after reviewing the new file adopts its identity.
    await writeSidecar(replacement.filePath, { tags: ['review'], description: 'verified' });
    const [success] = await editCollectionTags(root, [replacement], []);
    assert.deepEqual(success, { filePath: replacement.filePath, tags: ['review', 'done'] });
  });

  it('rechecks after a transient rename failure and publishes only unaffected siblings', async (t) => {
    const old = await item('reused.txt', ['review']);
    const good = await item('good.txt');
    const time = new Date('2026-01-01T12:30:00.000Z');
    await fs.utimes(old.filePath, time, time);
    old.mtime = time.getTime();
    const target = path.join(root, '.whale', 'wsd.json');
    const rename = fs.rename;
    let replaced = false;
    t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
      if (to !== target || replaced) return rename(from, to);
      replaced = true;
      await rename(old.filePath, path.join(other, 'replaced.txt'));
      await fs.writeFile(old.filePath, 'xyz');
      await fs.utimes(old.filePath, time, time);
      throw Object.assign(new Error('busy'), { code: 'EPERM' });
    });
    const [failed, saved] = await editCollectionTags(root, [old, good], []);
    assert.ok(replaced);
    assert.ok('error' in failed && failed.identity === old.identity);
    assert.match(failed.error, /replaced/);
    assert.deepEqual(saved, { filePath: good.filePath, tags: ['done'] });
    assert.deepEqual(refreshed, [['good.txt']]);
    const doc = JSON.parse(await fs.readFile(target, 'utf8'));
    assert.equal(doc.identities['reused.txt'], old.identity);
    assert.deepEqual(doc.files['reused.txt'].tags, ['review']);
    assert.equal(doc.identities['good.txt'], good.identity);
    assert.ok(!(await fs.readdir(path.dirname(target))).some((name) => name.endsWith('.tmp')));
  });

  it('allows index-only refresh to retire deleted entries and directories but not changed permissions', async () => {
    const a = await item('removed.txt');
    const b = await item('old/folder/gone.txt');
    await fs.unlink(a.filePath);
    await fs.rename(path.join(root, 'old'), path.join(other, 'gone'));
    const files = [a.filePath, b.filePath];
    await refreshCollectionIndex(root, files);
    assert.deepEqual(refreshed, [['removed.txt', 'old/folder/gone.txt']]);
    setReadOnlyRoots([path.join(root, 'old')]);
    await assert.rejects(refreshCollectionIndex(root, files), /read-only/);
    assert.equal(refreshed.length, 1);
    assert.ok(!existsSync(path.dirname(b.filePath)));
  });

  it('filters backfill candidates per entry without writing or walking the chosen directories', async (t) => {
    const file = await item('A/x.txt');
    const folder = await item('selected', [], true);
    const denied = await item('denied/x.txt');
    const flagged = await item('shared/x.txt');
    const nested = await item('nested', [], true);
    const sharedDir = path.dirname(flagged.filePath);
    await fs.mkdir(path.join(sharedDir, '.whale'));
    await fs.writeFile(shareDescriptorPath(sharedDir), '{}');
    const link = path.join(root, 'alias');
    await fs.symlink(path.dirname(file.filePath), link, process.platform === 'win32' ? 'junction' : 'dir');
    setAllowedRoots([root, other, nested.filePath]);
    setReadOnlyRoots([path.dirname(denied.filePath)]);
    const warn = t.mock.method(console, 'warn', () => undefined);
    const reads = t.mock.method(fs, 'readdir');
    const paths = [
      'relative', path.join(other, 'x.txt'), root, path.join(root, '.whale', 'index.db'), denied.filePath,
      folder.filePath, link, path.join(link, 'x.txt'), flagged.filePath, sharedDir, file.filePath, nested.filePath,
      path.join(root, 'missing'), path.join(root, 'missing', 'x.txt'), file.filePath,
    ];
    assert.deepEqual(await collectionBackfillPaths(root, paths), [folder.filePath, file.filePath]);
    assert.equal(reads.mock.calls.length, 0);
    assert.ok(warn.mock.calls.length > 0);
    assert.deepEqual(refreshed, []);
    assert.ok(!existsSync(path.join(root, '.whale', 'wsd.json')));
  });

  it('leaves legacy results browsable when the location is ineligible for backfill', async (t) => {
    const edit = await item('file.txt');
    const paths = [edit.filePath];
    const warn = t.mock.method(console, 'warn', () => undefined);
    shared = [root];
    assert.deepEqual(await collectionBackfillPaths(root, paths), []);
    shared = [];
    setReadOnlyRoots([root]);
    assert.deepEqual(await collectionBackfillPaths(root, paths), []);
    setReadOnlyRoots([]);
    setAllowedRoots([other]);
    assert.deepEqual(await collectionBackfillPaths(root, paths), []);
    assert.ok(warn.mock.calls.length > 0);
    assert.deepEqual(refreshed, []);
  });

  it('rechecks the file identity inside the lock even with identical size and timestamp', async (t) => {
    const edit = await item('target.txt');
    const time = new Date('2026-01-01T12:30:00.000Z');
    await fs.utimes(edit.filePath, time, time);
    edit.mtime = time.getTime();
    const rename = fs.rename;
    t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
      await rename(from, to);
      if (path.basename(String(to)) !== 'wsd.lock') return;
      await rename(edit.filePath, edit.filePath + '.orig');
      await fs.writeFile(edit.filePath, 'xyz');
      await fs.utimes(edit.filePath, time, time);
    });
    const result = await editCollectionTags(root, [edit], []);
    assert.match(JSON.stringify(result), /replaced/);
    const failure = result[0];
    assert.ok('error' in failure && failure.identity);
    const retry = await editCollectionTags(root, [{ ...edit, identity: failure.identity }], []);
    assert.ok('error' in retry[0] && retry[0].identity === failure.identity);
    assert.match(retry[0].error, /replaced/);
    assert.ok(!existsSync(path.join(root, '.whale', 'wsd.json')));
  });

  it('uses the original verified identity on a retry after repairing a damaged aggregate', async () => {
    const edit = await item('review.txt');
    const target = path.join(root, '.whale', 'wsd.json');
    await fs.writeFile(target, '{');
    const [failed] = await editCollectionTags(root, [edit], []);
    assert.ok('error' in failed && failed.identity);
    assert.equal(await fs.readFile(target, 'utf8'), '{');
    await fs.writeFile(target, '{"version":1,"files":{}}');
    const [saved] = await editCollectionTags(root, [{ ...edit, identity: failed.identity }], []);
    assert.deepEqual(saved, { filePath: edit.filePath, tags: ['done'] });
    assert.deepEqual(refreshed, [['review.txt']]);
  });

  it('refuses duplicate requests, malformed edits and replacement of filename tags', async () => {
    const edit = await item('a[pending].txt');
    await assert.rejects(editCollectionTags(root, [edit, edit], []), /duplicate/);
    await assert.rejects(editCollectionTags(root, [edit, { ...edit, add: [' '] }], []), /invalid/);
    await assert.rejects(editCollectionTags(root, [{ ...edit, mtime: NaN }], []), /invalid/);
    assert.match(JSON.stringify(await editCollectionTags(root, [edit], ['pending', 'done'])), /exclusive/);
    assert.match(JSON.stringify(await editCollectionTags(root, [{ ...edit, remove: ['pending'] }], [])), /embedded/);
    assert.ok(!existsSync(path.join(root, '.whale', 'wsd.json')));
  });

  it('marks successful writes with stale indexes and retries only indexing', async (t) => {
    const edit = await item('A/target.txt');
    const renames = t.mock.method(fs, 'rename');
    mode = 'error';
    assert.deepEqual(await editCollectionTags(root, [edit], []), [
      { filePath: edit.filePath, tags: ['done'], indexError: 'index worker offline' },
    ]);
    assert.deepEqual(await readSidecar(edit.filePath), { tags: ['done'] });
    mode = 'incomplete';
    await assert.rejects(refreshCollectionIndex(root, [edit.filePath]), /could not read/);
    mode = 'ok';
    await refreshCollectionIndex(root, [edit.filePath]);
    assert.deepEqual(refreshed, [['A/target.txt'], ['A/target.txt'], ['A/target.txt']]);
    const commits = renames.mock.calls.filter(({ arguments: [, to] }) => path.basename(String(to)) === 'wsd.json');
    assert.equal(commits.length, 1);
    await fs.unlink(path.join(root, '.whale', 'index.db'));
    await assert.rejects(refreshCollectionIndex(root, [edit.filePath]), /index is missing/);
  });
});
