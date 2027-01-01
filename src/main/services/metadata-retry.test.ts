import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setAllowedRoots, setReadOnlyRoots } from '../allowed-roots';
import { readSidecar, writeSidecar } from '../sidecar';
import { copyEntry, importExternal, moveEntry, renameEntry } from './fs-write';
import { captureIdentity, discardMetadataRetry, listMetadataRetries, queueTagStamp, retryMetadata } from './metadata-retry';

describe('metadata-only retry', () => {
  let root: string, from: string, dest: string, source: string, target: string;
  const sidecar = (dir: string) => path.join(dir, '.whale', 'wsd.json');
  const original = { tags: ['project', 'todo'], description: 'before' };
  const retry = (ids = listMetadataRetries().map((task) => task.id)) => retryMetadata(ids, ['todo', 'done']);

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-retry-'));
    setAllowedRoots([root]);
    from = path.join(root, 'from');
    dest = path.join(root, 'to');
    source = path.join(from, 'a.txt');
    target = path.join(dest, 'a.txt');
    await fs.mkdir(from);
    await fs.mkdir(path.join(dest, '.whale'), { recursive: true });
    await fs.writeFile(source, 'original');
    await writeSidecar(source, original);
    await fs.writeFile(sidecar(dest), '{');
  });

  afterEach(async () => {
    for (const { id } of listMetadataRetries()) await discardMetadataRetry(id);
    setReadOnlyRoots([]);
    setAllowedRoots([]);
    await fs.rm(root, { recursive: true, force: true });
  });

  for (const op of [copyEntry, moveEntry, renameEntry]) {
    it(op.name + ' retries only the sidecar, once, preserving later edits', async () => {
      assert.equal((await op(source, target)).metadataSynced, false);
      const [{ id }] = listMetadataRetries();
      assert.deepEqual(listMetadataRetries(), [{ id, target, status: 'pending' }]);
      assert.deepEqual(await retry(), []);
      assert.equal(listMetadataRetries()[0].status, 'failed');
      assert.equal(await fs.readFile(sidecar(dest), 'utf8'), '{');
      await fs.unlink(sidecar(dest));
      await fs.writeFile(target, 'edited in place');
      await writeSidecar(target, { tags: ['local', 'done'], description: 'newer' });
      if (op === copyEntry) await writeSidecar(source, { tags: ['changed after copy'] });
      const first = retry([id, id]);
      await discardMetadataRetry(id);
      assert.deepEqual(await retry([id]), []);
      assert.deepEqual(await first, [target]);
      assert.deepEqual(await retry([id]), []);
      assert.deepEqual(listMetadataRetries(), []);
      assert.deepEqual(await readSidecar(target), { tags: ['local', 'done', 'project'], description: 'newer' });
      assert.deepEqual((await fs.readdir(dest)).sort(), ['.whale', 'a.txt']);
      assert.equal(await fs.readFile(target, 'utf8'), 'edited in place');
      assert.equal(existsSync(source), op === copyEntry);
      assert.deepEqual((await readSidecar(source))?.tags, op === copyEntry ? ['changed after copy'] : undefined);
    });
  }

  it('finishes an in-directory rename after the aggregate becomes readable', async () => {
    const saved = await fs.readFile(sidecar(from));
    await fs.writeFile(sidecar(from), '{');
    const renamed = path.join(from, 'new.txt');
    assert.equal((await renameEntry(source, renamed)).metadataSynced, false);
    await fs.writeFile(sidecar(from), saved);
    assert.deepEqual(await retry(), [renamed]);
    assert.deepEqual(await readSidecar(renamed), original);
    assert.equal(existsSync(source), false);
    assert.equal(await readSidecar(source), null);
  });

  it('only resumes source cleanup if the destination was already published', async (t) => {
    await fs.unlink(sidecar(dest));
    await writeSidecar(path.join(from, 'sibling.txt'), { tags: ['keep'] });
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === sidecar(from)) throw new Error('source volume full');
      await rename(a, b);
    });
    assert.equal((await moveEntry(source, target)).metadataSynced, false);
    fault.mock.restore();
    assert.deepEqual(await readSidecar(target), original);
    await writeSidecar(target, { tags: ['user replaced tags'] });
    const before = await fs.readFile(sidecar(dest), 'utf8');
    assert.deepEqual(await retry(), [target]);
    assert.equal(await fs.readFile(sidecar(dest), 'utf8'), before);
    assert.equal(await readSidecar(source), null);
  });

  it('refuses a replaced target, a reused source name and revoked write access', async () => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    setReadOnlyRoots([dest]);
    assert.deepEqual(await retry(), []);
    setReadOnlyRoots([]);
    setAllowedRoots([from]);
    assert.deepEqual(await retry(), []);
    setAllowedRoots([root]);
    await fs.writeFile(source, 'replacement');
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'changed');
    await fs.unlink(source);
    await fs.rename(target, target + '.saved');
    await fs.writeFile(target, 'new');
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'changed');
    assert.equal(existsSync(sidecar(dest)), false);
    assert.match(await fs.readFile(sidecar(from), 'utf8'), /project/);
    const [{ id }] = listMetadataRetries();
    await discardMetadataRetry(id);
    assert.deepEqual(await retry([id]), []);
    assert.deepEqual(listMetadataRetries(), []);
  });

  it('retries an external read only for the original source, using the deduplicated target', async () => {
    setAllowedRoots([dest]);
    const saved = await fs.readFile(sidecar(from));
    await fs.writeFile(sidecar(from), '{');
    await fs.writeFile(target, 'existing');
    await fs.unlink(sidecar(dest));
    const { importedPaths: [imported] } = await importExternal([source], dest);
    assert.notEqual(imported, target);
    assert.ok(!JSON.stringify(listMetadataRetries()).includes('from'));
    await fs.writeFile(sidecar(from), saved);
    await fs.rename(source, source + '.saved');
    await fs.writeFile(source, 'replacement');
    assert.deepEqual(await retry(), []);
    await fs.unlink(source);
    await fs.rename(source + '.saved', source);
    assert.deepEqual(await retry(), [imported]);
    assert.deepEqual(await readSidecar(imported), original);
    assert.equal(await fs.readFile(target, 'utf8'), 'existing');
    assert.equal((await fs.readdir(dest)).length, 3);
  });

  it('combines a failed import and stage in one retry without overriding newer choices', async () => {
    const second = path.join(from, 'b.txt');
    await fs.writeFile(second, 'second');
    await writeSidecar(second, original);
    const { importedPaths } = await importExternal([source, second], dest);
    const workflow = ['todo', 'review', 'done'];
    for (const filePath of importedPaths) {
      queueTagStamp({ filePath, add: ['review'], remove: [] }, workflow, await captureIdentity(filePath));
    }
    const tasks = listMetadataRetries();
    assert.equal(tasks.length, 2);
    await fs.unlink(sidecar(dest));
    await writeSidecar(target, { tags: ['done'] });
    assert.equal((await retryMetadata(tasks.map((task) => task.id), workflow)).length, 2);
    assert.deepEqual((await readSidecar(target))?.tags, ['done', 'project']);
    assert.deepEqual((await readSidecar(importedPaths[1]))?.tags, ['project', 'review']);
  });

  it('keeps only outstanding imports and can finish from a captured snapshot', async () => {
    const second = path.join(from, 'b.txt');
    await fs.writeFile(second, 'second');
    await writeSidecar(second, { tags: ['b'] });
    await importExternal([source, second], dest);
    const other = path.join(dest, 'b.txt');
    await fs.unlink(sidecar(dest));
    await fs.unlink(source);
    await fs.rename(other, other + '.saved');
    assert.deepEqual(await retry(), [target]);
    assert.deepEqual(await readSidecar(target), original);
    assert.deepEqual(listMetadataRetries().map((item) => item.target), [other]);
    await fs.rename(other + '.saved', other);
    assert.deepEqual(await retry(), [other]);
    assert.deepEqual(await readSidecar(other), { tags: ['b'] });
  });
});
