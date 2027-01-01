import assert from 'node:assert/strict';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setAllowedRoots, setReadOnlyRoots } from '../allowed-roots';
import { readSidecar, writeSidecar } from '../sidecar';
import { copyEntry, importExternal, moveEntry, renameEntry } from './fs-write';
import {
  captureIdentity, discardMetadataRetry, drainMetadataRetries, flushMetadataRetries, initMetadataRetries,
  listMetadataRetries, metadataRetryList, queueTagStamp, retryMetadata,
} from './metadata-retry';

describe('metadata retry across application restarts', () => {
  let root: string, profile: string, file: string, from: string, dest: string, source: string, target: string;
  const sidecar = (dir: string) => path.join(dir, '.whale', 'wsd.json');
  const original = { tags: ['project', 'todo'], description: 'keep' };
  const stages = ['todo', 'done'];
  const restart = () => initMetadataRetries(profile);
  const retry = () => retryMetadata(listMetadataRetries().map(({ id }) => id), stages);

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-queue-'));
    profile = path.join(root, 'profile');
    file = path.join(profile, 'metadata-retries.json');
    from = path.join(root, 'source');
    dest = path.join(root, 'dest');
    source = path.join(from, 'a.txt');
    target = path.join(dest, 'a.txt');
    await fs.mkdir(from);
    await fs.mkdir(path.join(dest, '.whale'), { recursive: true });
    setAllowedRoots([from, dest]);
    await fs.writeFile(source, 'payload');
    await writeSidecar(source, original);
    await fs.writeFile(sidecar(dest), '{');
    await restart();
  });

  afterEach(async () => {
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    await fs.rm(root, { recursive: true, force: true });
  });

  for (const operation of [moveEntry, copyEntry]) {
    it(operation.name + ' restores one task, checks current permissions and never replays the file operation', async () => {
      assert.equal((await operation(source, target)).metadataSynced, false);
      const [{ id }] = listMetadataRetries();
      const before = await fs.stat(target, { bigint: true });
      await fs.unlink(sidecar(dest));
      setAllowedRoots([]);
      await restart();
      assert.equal(metadataRetryList().items[0].target, 'a.txt');
      assert.deepEqual(await retry(), []);
      setAllowedRoots([from, dest]);
      setReadOnlyRoots([dest]);
      assert.deepEqual(await retry(), []);
      setReadOnlyRoots([from]);
      if (operation === moveEntry) assert.deepEqual(await retry(), []);
      assert.ok(!existsSync(sidecar(dest)));
      setReadOnlyRoots([]);
      await restart();
      assert.equal(listMetadataRetries()[0].id, id);
      assert.deepEqual(await retry(), [target]);
      await restart();
      assert.deepEqual(listMetadataRetries(), []);
      assert.deepEqual(await retryMetadata([id], stages), []);
      const after = await fs.stat(target, { bigint: true });
      assert.equal(before.ino, after.ino);
      assert.equal(before.mtimeNs, after.mtimeNs);
      assert.deepEqual(await readSidecar(target), original);
      assert.equal(existsSync(source), operation === copyEntry);
      assert.deepEqual((await fs.readdir(dest)).sort(), ['.whale', 'a.txt']);
      assert.ok(!(await fs.readFile(file, 'utf8')).includes('project'));
    });
  }

  it('retains a cleanup-only checkpoint even if the original aggregate cannot be removed', async (t) => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    await restart();
    const remove = fs.rm;
    const fault = t.mock.method(fs, 'rm', async (p: string, options: Parameters<typeof fs.rm>[1]) => {
      if (p === sidecar(from)) throw new Error('source temporarily unwritable');
      await remove(p, options);
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.deepEqual(await readSidecar(target), original);
    await writeSidecar(target, { tags: ['manual'] });
    const saved = await fs.readFile(sidecar(dest), 'utf8');
    await restart();
    assert.deepEqual(await retry(), [target]);
    assert.equal(await fs.readFile(sidecar(dest), 'utf8'), saved);
    assert.equal(await readSidecar(source), null);
  });

  it('does not adopt a replacement or remove a recreated source, and persists dismissal', async () => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    await fs.writeFile(source, 'new file');
    await restart();
    assert.deepEqual(await retry(), []);
    await fs.unlink(source);
    await fs.rename(target, target + '.saved');
    await fs.writeFile(target, 'replacement');
    await restart();
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'changed');
    assert.ok(!existsSync(sidecar(dest)));
    assert.match(await fs.readFile(sidecar(from), 'utf8'), /project/);
    await discardMetadataRetry(listMetadataRetries()[0].id);
    await restart();
    assert.deepEqual(listMetadataRetries(), []);
  });

  it('rejects stale identity evidence at the old name after an in-directory rename', async () => {
    const saved = await fs.readFile(sidecar(from), 'utf8');
    await fs.writeFile(sidecar(from), '{');
    const renamed = path.join(from, 'renamed.txt');
    await renameEntry(source, renamed);
    const stale = JSON.parse(saved);
    stale.identities['a.txt'] = '0'.repeat(64);
    await fs.writeFile(sidecar(from), JSON.stringify(stale));
    await restart();
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'changed');
    await fs.writeFile(sidecar(from), saved);
    assert.deepEqual(await retry(), [renamed]);
    assert.deepEqual(await readSidecar(renamed), original);
  });

  it('restores a merged board stamp and source snapshot without retaining external paths', async () => {
    setAllowedRoots([dest]);
    await importExternal([source], dest);
    queueTagStamp({ filePath: target, add: ['done'], remove: [] }, stages, await captureIdentity(target));
    await flushMetadataRetries();
    assert.ok(!(await fs.readFile(file, 'utf8')).includes(JSON.stringify(source)));
    await fs.unlink(source);
    await fs.unlink(sidecar(dest));
    await restart();
    assert.equal(listMetadataRetries().length, 1);
    assert.deepEqual(await retry(), [target]);
    assert.deepEqual(await readSidecar(target), { ...original, tags: ['project', 'done'] });
  });

  it('does not restore external read permission from disk, even when the source id matches', async () => {
    setAllowedRoots([dest]);
    const saved = await fs.readFile(sidecar(from));
    await fs.writeFile(sidecar(from), '{');
    await importExternal([source], dest);
    await fs.unlink(sidecar(dest));
    await fs.writeFile(sidecar(from), saved);
    await restart();
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'sourceAccess');
    setAllowedRoots([from, dest]);
    setReadOnlyRoots([from]);
    await fs.rename(source, source + '.old');
    await fs.writeFile(source, 'replacement');
    assert.deepEqual(await retry(), []);
    await fs.unlink(source);
    await fs.rename(source + '.old', source);
    assert.deepEqual(await retry(), [target]);
    assert.deepEqual(await readSidecar(target), original);
  });

  it('serializes concurrent saves and restores interrupted tasks as idle', async () => {
    const second = path.join(dest, 'b.txt');
    await fs.writeFile(target, 'one');
    await fs.writeFile(second, 'two');
    const save = async (filePath: string) => {
      queueTagStamp({ filePath, add: ['done'], remove: [] }, stages, await captureIdentity(filePath));
      await flushMetadataRetries();
    };
    await Promise.all([save(target), save(second)]);
    const doc = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(doc.tasks.length, 2);
    doc.tasks[0].status = 'running';
    await fs.writeFile(file, JSON.stringify(doc));
    await fs.unlink(sidecar(dest));
    await restart();
    assert.ok(listMetadataRetries().every((task) => task.status === 'pending'));
    assert.equal((await retry()).length, 2);
    assert.deepEqual((await readSidecar(second))?.tags, ['done']);
    await restart();
    assert.deepEqual(listMetadataRetries(), []);
  });

  it('keeps corrupt, unsupported and unsafe documents intact and never runs a forged step', async () => {
    await copyEntry(source, target);
    const doc = JSON.parse(await fs.readFile(file, 'utf8'));
    const entry = doc.tasks[0];
    for (const text of [
      '{', JSON.stringify({ version: 99, tasks: [] }),
      JSON.stringify({ version: 2, tasks: [{ ...entry, attempt: {
        before: 'a'.repeat(64), staged: { temp: '../other.txt', identity: 'b'.repeat(64) },
      } }] }),
      JSON.stringify({ version: 1, tasks: [entry, entry] }),
      JSON.stringify({ version: 1, tasks: [{ ...entry, target: sidecar(dest) }] }),
      JSON.stringify({ version: 1, tasks: [{ ...entry, transfer: { ...entry.transfer, kind: 'delete' } }] }),
    ]) {
      await fs.writeFile(file, text);
      await restart();
      assert.equal(metadataRetryList().storageError, 'read');
      assert.deepEqual(listMetadataRetries(), []);
      queueTagStamp({ filePath: target, add: ['test'], remove: [] }, stages, await captureIdentity(target));
      await flushMetadataRetries();
      assert.equal(await fs.readFile(file, 'utf8'), text);
    }
    assert.equal(await fs.readFile(target, 'utf8'), 'payload');
    assert.equal(await fs.readFile(sidecar(dest), 'utf8'), '{');
  });

  it('drains an active retry on shutdown before the next session reads the queue', async () => {
    await copyEntry(source, target);
    await fs.unlink(sidecar(dest));
    const running = retry();
    await drainMetadataRetries();
    await restart();
    assert.deepEqual(listMetadataRetries(), []);
    assert.deepEqual(await running, [target]);
    assert.deepEqual(await readSidecar(target), original);
  });

  it('refuses a linked queue and a replaced profile directory', async () => {
    await copyEntry(source, target);
    const linked = path.join(root, 'linked.json');
    await fs.link(file, linked);
    await restart();
    assert.equal(metadataRetryList().storageError, 'read');
    assert.deepEqual(listMetadataRetries(), []);
    await fs.unlink(linked);
    await restart();
    await fs.rename(profile, profile + '.old');
    await fs.mkdir(profile);
    await fs.unlink(sidecar(dest));
    assert.deepEqual(await retry(), []);
    assert.equal(metadataRetryList().storageError, 'write');
    assert.ok(!existsSync(file));
    assert.ok(!existsSync(sidecar(dest)));
  });

  it('reports a replaced queue without turning a successful copy into an error', async () => {
    await fs.writeFile(file, 'other data');
    assert.equal((await copyEntry(source, target)).metadataSynced, false);
    assert.equal(metadataRetryList().storageError, 'write');
    assert.equal(listMetadataRetries().length, 1);
    await discardMetadataRetry(listMetadataRetries()[0].id);
    assert.equal(listMetadataRetries().length, 1);
    assert.equal(await fs.readFile(file, 'utf8'), 'other data');
    assert.equal(await fs.readFile(target, 'utf8'), 'payload');
  });
});
