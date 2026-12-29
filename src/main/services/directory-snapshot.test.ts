import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { expandDirectory, type DirectoryProgress } from '../../shared/directory-stream';
import { readDirectorySnapshot } from './directory-snapshot';
import { listDirectoryLimited } from './fs-read';

describe('desktop directory transport', () => {
  it('round trips a compact refresh and replaces a bad native result with real stats', async (t) => {
    const dir = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-compact-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await fs.mkdir(path.join(dir, 'folder.ext'));
    await fs.writeFile(path.join(dir, '.hidden'), 'private');
    for (let i = 0; i < 256; i++) await fs.writeFile(path.join(dir, i + '-测试.TXT'), String(i));
    const options = { limit: 256, showHiddenFiles: false };
    const expected = (await listDirectoryLimited(dir, options.limit, false)).entries;
    const pairs = Float64Array.from(expected.flatMap((e) => [
      e.isDirectory ? -1 : e.size, Date.parse(e.modified),
    ]));
    const read = (compact: boolean, data: Float64Array | null) =>
      readDirectorySnapshot(dir, { ...options, compact }, undefined, (_prefix, names) => {
        assert.deepEqual(names, expected.map((e) => e.name));
        return data;
      });
    const compact = JSON.parse(await read(true, pairs));
    assert.equal(compact.directoryCount, 1);
    assert.deepEqual(expandDirectory(compact), expected);
    assert.deepEqual(JSON.parse(await read(false, pairs)), expected);
    assert.throws(() => expandDirectory({ ...compact, directoryCount: 257 }), /Invalid/);
    assert.throws(() => expandDirectory({ ...compact, sizes: [] }), /Invalid/);

    const stale = pairs.slice();
    stale[0] = 0; // a directory reported as a file
    const corrupt = pairs.slice();
    corrupt[corrupt.length - 1] = NaN;
    for (const invalid of [null, stale, corrupt, pairs.slice(2)]) {
      assert.deepEqual(JSON.parse(await read(true, invalid)), expected);
    }
  });

  it('streams the validated native tail in contiguous batches without losing directories or the final row', async (t) => {
    const dir = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-batches-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    // Only the head needs real files. Keep the second directory group in the bulk suffix.
    const count = 96 + 2 * 2048 + 1;
    const children = Array.from({ length: count }, (_, i) => ({
      name: String(i).padStart(4, '0'), isDirectory: () => i < 100, isFile: () => i >= 100,
    }));
    for (const child of children.slice(0, 96)) await fs.mkdir(path.join(dir, child.name));
    t.mock.method(fs, 'readdir', async () => children);
    const messages: DirectoryProgress[] = [];
    const result = await readDirectorySnapshot(dir, { limit: count, showHiddenFiles: false, compact: true },
      (json) => messages.push(JSON.parse(json)), (prefix, names) => {
        assert.equal(messages.length, 1, 'the first screen precedes the native lookup');
        assert.equal(prefix, dir + path.sep);
        assert.deepEqual(names, children.slice(96).map((child) => child.name));
        return Float64Array.from(names.flatMap((name) => [Number(name) < 100 ? -1 : Number(name), Number(name)]));
      });
    assert.deepEqual(JSON.parse(result), { complete: count, messages: 4 });
    const [preview, ...batches] = messages;
    assert.ok('head' in preview);
    assert.equal(preview.head.length, 96);
    assert.equal(preview.directoryCount, 4);
    let offset = 96;
    for (const batch of batches) {
      assert.ok('sizes' in batch);
      assert.equal(batch.offset, offset);
      assert.equal(batch.sizes.length, Math.min(2048, count - offset));
      assert.equal(batch.modified.length, batch.sizes.length);
      for (const [i, size] of batch.sizes.entries()) {
        assert.equal(size, offset + i < 100 ? 0 : offset + i);
        assert.equal(batch.modified[i], new Date(offset + i).toISOString());
      }
      offset += batch.sizes.length;
    }
    assert.equal(offset, count);
  });
});
