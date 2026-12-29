import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, realpathSync, type Dirent } from 'fs';
import os from 'os';
import path from 'path';
import { compareNames } from '../../shared/name-collator';
import { expandTree } from '../../shared/directory-stream';
import { compactTree, directorySelection, invalidateSelection, selectChildren, takeTree } from './directory-selection';
import { listDirectoryLimited, treeSnapshot } from './fs-read';

describe('bounded directory order', () => {
  it('matches full stable sort and slice across late folders, ties, mixed scripts and hidden entries', () => {
    const children: Dirent[] = Array.from({ length: 5003 }, (_, i) => {
      const prefix = ['é', 'E', 'e', '新', 'a', 'A', '旧', '.hidden'][i % 8];
      return {
        name: prefix + (i * 73 % 113),
        isDirectory: () => i % 9 === 0 || i > 4990,
      } as Dirent;
    });
    for (const ordered of [children, [...children].reverse()]) {
      for (const hidden of [true, false]) {
        const sorted = ordered.filter((d) => hidden || !d.name.startsWith('.')).sort((a, b) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) || compareNames(a.name, b.name));
        for (const k of [1, 3, 51, 512, 2500, 5003, 10001]) {
          const { selected, total } = selectChildren(ordered, k, hidden);
          assert.equal(total, sorted.length);
          assert.equal(selected.length, Math.min(k, total));
          assert.ok(selected.every((item, i) => item === sorted[i]), 'stable order including equal keys');
        }
      }
    }
  });

  it('hands all tree names to one reader only and rejects special, expired or invalidated sets', async (t) => {
    const root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-tree-'));
    t.after(() => {
      invalidateSelection(root);
      return fs.rm(root, { recursive: true, force: true });
    });
    const names = ['.whale', '.hidden', 'Thumbs.db', '子目录', ...Array.from({ length: 10002 }, (_, i) => String(i))];
    const items = names.map((name) => ({
      name, isDirectory: () => name === '子目录', isFile: () => name !== '子目录',
    })) as Dirent[];
    const readdir = t.mock.method(fs, 'readdir', async () => items);
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const prepare = () => directorySelection(root, 10001, false, true);
    const flat = await prepare();
    assert.equal(flat.selected.length, 10001);
    assert.equal(flat.total, 10003);
    const rows = expandTree(await treeSnapshot(root));
    assert.equal(rows.length, 10004);
    assert.equal(rows[0].name, '.hidden');
    assert.ok(rows[1].isDirectory);
    assert.equal(readdir.mock.callCount(), 1);
    assert.ok(await takeTree(root) === undefined);
    invalidateSelection(root);
    await prepare();
    now += 3001;
    assert.ok(await takeTree(root) === undefined);
    invalidateSelection(root);
    await prepare();
    invalidateSelection(root);
    assert.ok(await takeTree(root) === undefined);
    await prepare();
    await fs.utimes(root, 1000000000, 1000000000);
    assert.ok(await takeTree(root) === undefined);
    assert.ok(compactTree('', items, 2) === undefined);
    const link = { name: 'link', isDirectory: () => false, isFile: () => false } as Dirent;
    assert.ok(compactTree('', [link]) === undefined);
  });

  it('evicts the least recently used selection and rejects in-flight or expired snapshots', async (t) => {
    const root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-lru-'));
    t.after(() => {
      invalidateSelection(root);
      return fs.rm(root, { recursive: true, force: true });
    });
    const dirs = ['a', 'b', 'c', 'd'].map((v) => path.join(root, v));
    for (const dir of dirs) await fs.mkdir(dir);
    const items = Array.from({ length: 512 }, (_, i) => ({
      name: String(i), isDirectory: () => false, isFile: () => true,
    }));
    let now = 1;
    t.mock.method(performance, 'now', () => now);
    let changeDuringScan = false;
    const readdir = t.mock.method(fs, 'readdir', async () => {
      if (changeDuringScan) invalidateSelection(root);
      return items;
    });
    const visit = (i: number) => directorySelection(dirs[i], 10001, false, true);
    for (const i of [0, 1, 2, 0, 3, 0]) await visit(i);
    assert.equal(readdir.mock.callCount(), 4);
    await visit(1);
    assert.equal(readdir.mock.callCount(), 5, 'entry 1 was the least recently used');
    now += 10001;
    await visit(1);
    assert.equal(readdir.mock.callCount(), 6, 'expiry forces a new scan');
    invalidateSelection(root);
    changeDuringScan = true;
    await visit(0);
    changeDuringScan = false;
    await visit(0);
    assert.equal(readdir.mock.callCount(), 8, 'an invalidated scan cannot repopulate the cache');
  });

  it('reuses only unchanged desktop names and keeps file stats and tree contents fresh', async (t) => {
    const root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-revisit-'));
    t.after(() => {
      invalidateSelection(root);
      return fs.rm(root, { recursive: true, force: true });
    });
    const file = path.join(root, '0.txt');
    await fs.mkdir(path.join(root, '.whale'));
    await fs.mkdir(path.join(root, 'Folder'));
    await fs.writeFile(path.join(root, '.hidden'), 'hidden');
    for (let i = 0; i < 512; i++) await fs.writeFile(path.join(root, i + '.txt'), 'old');
    const tree = await treeSnapshot(root);
    assert.ok(!Array.isArray(tree));
    const rows = expandTree(JSON.parse(JSON.stringify(tree)));
    assert.equal(rows.length, 514);
    assert.ok(rows.find((item) => item.name === 'Folder')?.isDirectory);
    assert.equal(rows.find((item) => item.path === file)?.extension, 'txt');

    const readdir = t.mock.method(fs, 'readdir');
    const visit = () => listDirectoryLimited(root, 10001, false, () => {});
    const first = await visit();
    assert.equal(first.total, 513);
    assert.equal(first.entries[1].size, 3);
    await fs.writeFile(file, 'changed');
    assert.equal((await visit()).entries[1].size, 7);
    assert.equal(readdir.mock.callCount(), 1, 'no second enumeration');
    assert.equal((await directorySelection(root, 10001, true, true)).total, 514);
    assert.equal(readdir.mock.callCount(), 2);
    await directorySelection(root, 10001, true, false);
    assert.equal(readdir.mock.callCount(), 3, 'forced read bypasses cache');
    invalidateSelection(root);
    await visit();
    assert.equal(readdir.mock.callCount(), 4);
    await fs.rename(file, path.join(root, 'replacement.txt'));
    // Make this deterministic even on filesystems with coarse timestamps.
    await fs.utimes(root, 1000000000, 1000000000);
    const after = await visit();
    assert.equal(readdir.mock.callCount(), 5);
    assert.ok(!after.entries.some((item) => item.path === file));
    assert.ok(after.entries.some((item) => item.name === 'replacement.txt'));
  });
});
