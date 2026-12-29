import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, realpathSync } from 'fs';
import os from 'os';
import path from 'path';
import {
  listDirectoryForTree,
  listDirectoryChanges,
  listDirectoryLimited,
  listDirectoryRecursive,
} from './fs-read';

describe('directory browsing workload', () => {
  let root: string;
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-list-'));
  });
  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('filters hidden folders and internal files before spending the flat limit', async (t) => {
    for (const name of ['.whale', '.hidden', 'real']) await fsp.mkdir(path.join(root, name));
    for (const name of ['.skip', 'Thumbs.db', 'a.txt', 'b.txt']) {
      await fsp.writeFile(path.join(root, name), 'hello');
    }
    const stat = t.mock.method(fsp, 'stat');
    const result = await listDirectoryLimited(root, 2, false);
    assert.equal(stat.mock.callCount(), 2);
    assert.equal(result.total, 3);
    assert.deepEqual(result.entries.map((e) => e.name), ['real', 'a.txt']);
    assert.equal(result.entries[1].size, 5);
    const withHidden = await listDirectoryLimited(root, 10, true);
    assert.equal(withHidden.total, 5);
    assert.ok(withHidden.entries.every((e) => e.name !== '.whale'));
  });

  it('keeps large batches ordered and reads fresh attributes on every listing', async () => {
    const dir = path.join(root, 'sub');
    await fsp.mkdir(dir);
    await fsp.mkdir(path.join(root, '.whale'));
    await fsp.writeFile(path.join(root, '.hidden'), 'skip');
    await fsp.symlink(dir, path.join(root, 'a-link'), process.platform === 'win32' ? 'junction' : 'dir');
    for (let i = 0; i < 260; i++) {
      await fsp.writeFile(path.join(root, `f${i}.TXT`), String(i));
    }
    const first = await listDirectoryLimited(root, 261, false);
    assert.equal(first.total, 262);
    assert.equal(first.entries.length, 261);
    assert.deepEqual(first.entries.slice(0, 2).map((e) => e.name), ['a-link', 'sub']);
    for (const item of first.entries.slice(2)) {
      assert.equal(item.path, path.join(root, item.name));
      assert.equal(item.extension, 'txt');
      assert.equal(item.size, item.name.slice(1, -4).length);
      assert.ok(item.isFile && Number.isFinite(Date.parse(item.modified)));
    }
    const file = path.join(root, 'f10.TXT');
    await fsp.writeFile(file, 'updated');
    await fsp.utimes(file, 1000000000, 1000000000);
    await fsp.unlink(path.join(root, 'f20.TXT'));
    const next = await listDirectoryLimited(root, 300, false);
    assert.equal(next.entries.length, 261);
    assert.ok(!next.entries.some((e) => e.name === 'f20.TXT'));
    const updated = next.entries.find((e) => e.path === file);
    assert.equal(updated?.size, 7);
    assert.equal(updated?.modified, new Date(1000000000000).toISOString());
  });

  it('previews every name with real first-screen attributes, then fills only the tail', async (t) => {
    for (let i = 0; i < 516; i++) {
      await fsp.writeFile(path.join(root, `f${i}.txt`), 'six');
    }
    const stat = t.mock.method(fsp, 'stat');
    let previews = 0;
    const result = await listDirectoryLimited(root, 512, false, (preview) => {
      if ('head' in preview) {
        previews++;
        assert.equal(preview.names.length, 416);
        assert.equal(preview.directoryCount, 0);
        assert.equal(preview.prefix, root + path.sep);
        assert.equal(stat.mock.callCount(), 96);
        assert.ok(preview.head.every((e) => e.size === 3 && e.modified && !e.metadataPending));
      } else {
        assert.equal(previews, 1);
        assert.equal(preview.offset, 96);
        assert.equal(preview.sizes.length, 416);
        assert.ok(preview.sizes.every((size) => size === 3));
        assert.ok(preview.modified.every(Boolean));
        assert.ok(!JSON.stringify(preview).includes('.txt'));
      }
    });
    assert.equal(result.streamed, true);
    assert.equal(previews, 1);
    assert.equal(result.total, 516);
    assert.equal(result.entries.length, 512);
    assert.ok(result.entries.every((e) => e.size === 3 && !e.metadataPending));
    assert.equal(stat.mock.callCount(), 96, 'large tail uses the bounded callback pool');
    await listDirectoryLimited(root, 10, false, () => assert.fail('small folder sent preview'));
  });

  it('accepts one complete tail lookup and falls back on incomplete or mismatched attributes', async () => {
    for (let i = 0; i < 512; i++) await fsp.writeFile(path.join(root, i + '.txt'), 'hello');
    const expected = (await listDirectoryLimited(root, 512, false)).entries;
    const phases: string[] = [];
    let firstScreen: readonly unknown[] | undefined;
    const fast = await listDirectoryLimited(root, 512, false, (message) => {
      if ('head' in message) firstScreen = message.head;
      phases.push('head' in message ? 'head' : 'tail');
    }, (prefix, names) => {
      phases.push('lookup');
      assert.equal(prefix, path.join(root, '_').slice(0, -1));
      assert.deepEqual(names, expected.slice(96).map((e) => e.name));
      return Float64Array.from(expected.slice(96).flatMap((e) => [e.size, Date.parse(e.modified)]));
    });
    assert.deepEqual(phases, ['head', 'lookup', 'tail']);
    assert.equal(firstScreen?.length, 96, 'assembling the result must not mutate the published head');
    assert.deepEqual(fast.entries, expected);
    for (const pairs of [null, new Float64Array(4), new Float64Array(832).fill(-1),
      new Float64Array(832).fill(NaN)]) {
      const fallback = await listDirectoryLimited(root, 512, false, () => {}, () => pairs);
      assert.deepEqual(fallback.entries, expected);
    }
  });

  it('only stats named visible changes using the actual spelling on disk', async (t) => {
    for (const file of ['one.txt', 'two.txt', '.hidden']) await fsp.writeFile(path.join(root, file), file);
    const stat = t.mock.method(fsp, 'stat');
    const changes = await listDirectoryChanges(root, ['two.txt', 'missing', '.hidden', 'two.txt'], false);
    assert.equal(changes.total, 2);
    assert.deepEqual(changes.entries.map((e) => e.name), ['two.txt']);
    assert.equal(stat.mock.callCount(), 1);
    for (const name of ['..', '', 'a/b', 'a\\b', 'a\0b']) {
      await assert.rejects(listDirectoryChanges(root, [name], true), /Invalid/);
    }
    await assert.rejects(listDirectoryChanges(root, Array(129).fill('one.txt'), true), /Invalid/);
  });

  it('lists the full tree using Dirents, resolving only links for their actual type', async (t) => {
    const child = path.join(root, 'dir');
    await fsp.mkdir(child);
    await fsp.mkdir(path.join(root, '.whale'));
    await fsp.writeFile(path.join(root, 'Picture.JPG'), 'data');
    await fsp.symlink(child, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const stat = t.mock.method(fsp, 'stat');
    const tree = await listDirectoryForTree(root);
    assert.equal(stat.mock.callCount(), 1);
    assert.equal(tree.length, 3);
    assert.ok(tree.find((e) => e.name === 'link')?.isDirectory);
    const image = tree.find((e) => e.name === 'Picture.JPG');
    assert.ok(image?.isFile);
    assert.equal(image.extension, 'jpg');
    assert.equal(image.path, path.join(root, 'Picture.JPG'));
  });

  it('shares the cap across ordered siblings and stops before visiting the next branch', async (t) => {
    for (const dir of ['c', 'b', 'a', '.hidden', '.whale']) {
      await fsp.mkdir(path.join(root, dir));
      for (const name of ['2.txt', '1.txt', '3.txt']) {
        await fsp.writeFile(path.join(root, dir, name), 'text');
      }
    }
    const stat = t.mock.method(fsp, 'stat');
    const readdir = t.mock.method(fsp, 'readdir');
    const entries = await listDirectoryRecursive(root, 2, 7, false);
    assert.equal(stat.mock.callCount(), 7);
    assert.equal(readdir.mock.callCount(), 3);
    assert.deepEqual(entries.map((e) => path.relative(root, e.path).split(path.sep).join('/')),
      ['a', 'b', 'c', 'a/1.txt', 'a/2.txt', 'a/3.txt', 'b/1.txt']);
    assert.deepEqual(await listDirectoryRecursive(root, 3, 0), []);
    assert.equal(readdir.mock.callCount(), 3);
  });
});
