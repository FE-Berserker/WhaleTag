import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setAllowedRoots, setReadOnlyRoots } from '../allowed-roots';
import { moveEntry } from './fs-write';
import {
  discardMetadataRetry, flushMetadataRetries, initMetadataRetries, listMetadataRetries,
  metadataRetryList, readMetadataRetryList, resumeMoveCleanup, retryMetadata, setMetadataClosing,
} from './metadata-retry';

describe('cross-volume copy intent before the first destination write', () => {
  let root: string, profile: string, queue: string, from: string, to: string, source: string, target: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-intent-'));
    profile = path.join(root, 'profile');
    queue = path.join(profile, 'metadata-retries.json');
    from = path.join(root, 'from');
    to = path.join(root, 'to');
    source = path.join(from, 'original');
    target = path.join(to, 'copy');
    await fs.mkdir(from);
    await fs.mkdir(to);
    setAllowedRoots([from, to]);
    await initMetadataRetries(profile);
  });

  afterEach(async () => {
    setMetadataClosing(true);
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    await fs.rm(root, { recursive: true, force: true });
  });

  const check = async () => (await readMetadataRetryList()).items[0]?.copyCheck;
  const readQueue = () => fs.readFile(queue, 'utf8');

  // Stop at the actual exclusive open, data write or journal publication.
  // No catch, finally, autosave or shutdown handler can complete the move.
  async function interrupt(at: 'before' | 'bytes' | 'file' | 'tree' | 'complete tree' | 'save' | 'saved' | 'reserved' | 'unbound') {
    if (at.includes('tree')) {
      await fs.mkdir(path.join(source, 'nested'), { recursive: true });
      for (const name of ['a', 'b']) await fs.writeFile(path.join(source, 'nested', name), name);
    } else await fs.writeFile(source, 'original');
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '-r', require.resolve('ts-node/register/transpile-only'), '-e', `
        const [roots, api, service, profile, queue, from, to, source, target, at] = process.argv.slice(1);
        const fs = require('node:fs');
        require(roots).setAllowedRoots([from, to]);
        const retry = require(api);
        const writer = require(service);
        const { rename, cp, open } = fs.promises;
        const stop = () => { fs.writeSync(1, 'interrupted'); process.exit(0); };
        const readQueue = () => JSON.parse(fs.readFileSync(queue, 'utf8'));
        fs.promises.rename = async (a, b) => {
          if (a === source && b === target) throw Object.assign(new Error(), {code: 'EXDEV'});
          const next = b === queue && JSON.parse(fs.readFileSync(a, 'utf8')).tasks[0];
          if (next?.ownership && at === 'unbound') stop();
          if (next?.cleanup && at === 'save') stop();
          await rename(a, b);
          if (next?.ownership && at === 'reserved') stop();
          if (next?.cleanup && at === 'saved') stop();
        };
        fs.promises.cp = async (...args) => {
          await cp(...args);
          if (at === 'tree') stop();
        };
        fs.promises.open = async (...args) => {
          if (args[1] !== 'ax') return open(...args);
          if (readQueue().version !== 4 || !readQueue().tasks[0].copyPlan) throw Error('No prior plan');
          if (at === 'before') stop();
          const handle = await open(...args);
          const write = handle.write.bind(handle);
          handle.write = async (buf, offset, length, position) => {
            const doc = readQueue();
            if (!doc.tasks[0].ownership || doc.version !== 5) throw Error('No prior destination proof');
            const result = await write(buf, offset, at === 'bytes' ? 4 : length, position);
            if (at === 'file' || at === 'complete tree' || at === 'bytes') stop();
            return result;
          };
          return handle;
        };
        retry.initMetadataRetries(profile).then(() => writer.moveEntry(source, target))
          .then(() => { process.exitCode = 2; });
      `,
      require.resolve('../allowed-roots'), require.resolve('./metadata-retry'), require.resolve('./fs-write'),
      profile, queue, from, to, source, target, at,
    ], { env, windowsHide: true, timeout: 60_000 });
    assert.equal(stdout, 'interrupted');
    const before = await readQueue();
    await initMetadataRetries(profile);
    const [item] = listMetadataRetries();
    assert.equal(item.cleanupSource, source);
    assert.equal(item.target, target);
    assert.equal(item.status, 'pending');
    assert.equal(await readQueue(), before);
    return item.id;
  }

  for (const [at, result] of [
    ['before', 'missing'], ['bytes', 'incomplete'], ['tree', 'incomplete'],
    ['unbound', 'incomplete'], ['reserved', 'incomplete'],
  ] as const) {
    it('classifies a crash at ' + at + ' without replaying or deleting either end', async (t) => {
      const id = await interrupt(at);
      const before = await readQueue();
      const stat = existsSync(target) ? await fs.lstat(target, { bigint: true }) : null;
      const cp = t.mock.method(fs, 'cp');
      assert.equal(await check(), result);
      assert.deepEqual(await retryMetadata([id], []), []);
      assert.equal(await resumeMoveCleanup(id, [], async () => assert.fail('no approval for a plan')), null);
      await assert.rejects(moveEntry(source, target + '-another'), /Interrupted move/);
      await flushMetadataRetries();
      assert.equal(await readQueue(), before);
      assert.equal(cp.mock.callCount(), 0);
      await discardMetadataRetry(id);
      assert.deepEqual(listMetadataRetries(), []);
      assert.ok(existsSync(source));
      assert.equal(existsSync(target), !!stat);
      if (stat) {
        const after = await fs.lstat(target, { bigint: true });
        assert.equal(after.ino, stat.ino);
        assert.equal(after.mtimeNs, stat.mtimeNs);
      }
      if (at === 'bytes') assert.equal(await fs.readFile(target, 'utf8'), 'orig');
      if (at === 'tree') assert.equal((await fs.readdir(path.join(target, 'nested'))).length, 1);
    });
  }

  for (const at of ['file', 'complete tree', 'save'] as const) {
    it('recognizes an owned complete copy before final journaling: ' + at, async (t) => {
      const id = await interrupt(at);
      const before = await readQueue();
      assert.equal(JSON.parse(before).version, 5);
      const dest = at.includes('tree') ? path.join(target, 'nested', 'b') : target;
      const stat = await fs.stat(dest, { bigint: true });
      const cp = t.mock.method(fs, 'cp');
      const open = t.mock.method(fs, 'open');
      assert.equal(await check(), 'owned');
      assert.deepEqual(await retryMetadata([id], []), []);
      assert.equal(await resumeMoveCleanup(id, [], async () => false), null);
      assert.equal(await readQueue(), before);
      assert.ok(existsSync(source));
      const pending = resumeMoveCleanup(id, [], async () => true);
      assert.equal(await resumeMoveCleanup(id, [], async () => assert.fail('second confirmation')), null);
      assert.ok((await pending)?.metadataSynced);
      assert.ok(!existsSync(source));
      const after = await fs.stat(dest, { bigint: true });
      assert.equal(after.ino, stat.ino);
      assert.equal(after.mtimeNs, stat.mtimeNs);
      assert.equal(cp.mock.callCount(), 0);
      assert.ok(!open.mock.calls.some(({ arguments: args }) => args[1] === 'ax'));
      assert.equal(await resumeMoveCleanup(id, [], async () => true), null);
      await initMetadataRetries(profile);
      assert.deepEqual(listMetadataRetries(), []);
    });
  }

  it('allows confirmed cleanup after destination identities are durable, before verification begins', async (t) => {
    const id = await interrupt('saved');
    assert.equal(await check(), undefined);
    assert.ok(existsSync(source) && existsSync(target));
    const before = await fs.stat(target, { bigint: true });
    const copy = t.mock.method(fs, 'cp');
    assert.equal(await resumeMoveCleanup(id, [], async () => false), null);
    assert.ok(existsSync(source));
    assert.ok((await resumeMoveCleanup(id, [], async () => true))?.metadataSynced);
    assert.ok(!existsSync(source));
    assert.equal((await fs.stat(target, { bigint: true })).ino, before.ino);
    assert.equal(copy.mock.callCount(), 0);
  });

  function stopAfterCopy(t: TestContext, mutate?: () => Promise<void>) {
    const rename = fs.rename;
    t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (a === source && b === target) throw Object.assign(new Error(), { code: 'EXDEV' });
      await rename(a, b);
    });
    const open = fs.open;
    let writes = 0;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      if (args[1] === 'ax' && mutate) await mutate();
      const handle = await open(...args);
      if (args[1] === 'ax') {
        const close = handle.close.bind(handle);
        t.mock.method(handle, 'close', async () => {
          await close();
          writes++;
          throw new Error('copy interrupted');
        });
      }
      return handle;
    });
    return () => writes;
  }

  it('keeps a legacy source-only plan read-only even when all contents match', async () => {
    const id = await interrupt('file');
    const doc = JSON.parse(await readQueue());
    doc.version = 4;
    delete doc.tasks[0].ownership;
    delete doc.tasks[0].targetId;
    await fs.writeFile(queue, JSON.stringify(doc));
    await initMetadataRetries(profile);
    assert.equal(await check(), 'matching');
    assert.equal(await resumeMoveCleanup(id, [], async () => assert.fail('legacy plan')), null);
    assert.ok(existsSync(source) && existsSync(target));
  });

  it('also records ownership for an empty file before closing the exclusive handle', async (t) => {
    await fs.writeFile(source, '');
    stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    await initMetadataRetries(profile);
    assert.equal(await check(), 'owned');
    const [task] = listMetadataRetries();
    assert.ok((await resumeMoveCleanup(task.id, [], async () => true))?.metadataSynced);
    assert.ok(!existsSync(source));
    assert.equal((await fs.stat(target)).size, 0);
  });

  it('validates each earlier directory member before allowing cleanup', async () => {
    const id = await interrupt('complete tree');
    const proof = JSON.parse(await readQueue()).tasks[0].ownership;
    const member = proof.file.endsWith('b') ? 'a' : 'b';
    const earlier = path.join(target, 'nested', member);
    await fs.writeFile(earlier, 'user edit');
    assert.equal(await check(), 'changed');
    assert.equal(await resumeMoveCleanup(id, [], async () => assert.fail('conflicting tree')), null);
    assert.deepEqual((await fs.readdir(path.join(source, 'nested'))).sort(), ['a', 'b']);
    assert.equal(await fs.readFile(earlier, 'utf8'), 'user edit');
  });

  it('keeps an empty reserved destination untouched when its proof cannot be saved', async (t) => {
    await fs.writeFile(source, 'original');
    const rename = fs.rename;
    const failure = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (a === source && b === target) throw Object.assign(new Error(), { code: 'EXDEV' });
      if (b === queue && existsSync(target)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      await rename(a, b);
    });
    await assert.rejects(moveEntry(source, target), /before writing payload/);
    assert.equal((await fs.stat(target)).size, 0);
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    assert.equal(JSON.parse(await readQueue()).version, 4);
    failure.mock.restore();
    await flushMetadataRetries();
    await initMetadataRetries(profile);
    assert.equal(await check(), 'incomplete');
    assert.equal(await resumeMoveCleanup(listMetadataRetries()[0].id, [], async () => true), null);
    assert.equal((await fs.stat(target)).size, 0);
  });

  it('never overwrites data added during the ownership checkpoint', async (t) => {
    await fs.writeFile(source, 'original');
    const rename = fs.rename;
    let modified = false;
    t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (a === source && b === target) throw Object.assign(new Error(), { code: 'EXDEV' });
      await rename(a, b);
      if (b === queue && existsSync(target) && !modified) {
        modified = true;
        await fs.writeFile(target, 'user edit');
      }
    });
    await assert.rejects(moveEntry(source, target), /changed/);
    assert.equal(await fs.readFile(target, 'utf8'), 'user edit');
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    assert.equal(await check(), 'changed');
  });

  it('retains the saved proof if the cleanup transition fails and the application exits', async (t) => {
    const id = await interrupt('file');
    const raw = await readQueue();
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      await rename(a, b);
    });
    await assert.rejects(resumeMoveCleanup(id, [], async () => true), /Cannot persist/);
    assert.equal(await readQueue(), raw);
    assert.ok(existsSync(source) && existsSync(target));
    fault.mock.restore();
    await initMetadataRetries(profile);
    assert.equal(await check(), 'owned');
    assert.ok((await resumeMoveCleanup(id, [], async () => true))?.metadataSynced);
    assert.ok(!existsSync(source));
  });

  it('rechecks the selected target after confirmation, including an identical replacement', async (t) => {
    await fs.writeFile(source, 'original');
    stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    await initMetadataRetries(profile);
    const [task] = listMetadataRetries();
    assert.equal(await check(), 'owned');
    await assert.rejects(resumeMoveCleanup(task.id, [], async () => {
      await fs.rename(target, target + '-old');
      await fs.writeFile(target, 'original');
      return true;
    }));
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    assert.equal(await fs.readFile(target, 'utf8'), 'original');
    assert.equal(await check(), 'changed');
  });

  it('does not delete after a new source edit while the native prompt is open', async (t) => {
    await fs.writeFile(source, 'original');
    stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    await initMetadataRetries(profile);
    const [task] = listMetadataRetries();
    assert.equal(await check(), 'owned');
    await assert.rejects(resumeMoveCleanup(task.id, [], async () => {
      await fs.writeFile(source, 'modified');
      return true;
    }));
    assert.equal(await fs.readFile(source, 'utf8'), 'modified');
    assert.equal(await fs.readFile(target, 'utf8'), 'original');
  });

  it('never takes ownership of another file with equal bytes, or adopts edits to both ends', async (t) => {
    await fs.writeFile(source, 'original');
    const copy = stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    await initMetadataRetries(profile);
    const [{ id }] = listMetadataRetries();
    assert.equal(await check(), 'owned');
    await fs.rename(target, target + '-previous');
    await fs.writeFile(target, 'original');
    assert.equal(await check(), 'changed');
    assert.equal(await resumeMoveCleanup(id, [], async () => true), null);
    await fs.writeFile(target, 'bad');
    assert.equal(await check(), 'changed');
    await fs.writeFile(target, 'modified');
    assert.equal(await check(), 'changed');
    await fs.writeFile(source, 'modified');
    assert.equal(await check(), 'changed');
    assert.equal(await resumeMoveCleanup(id, [], async () => true), null);
    assert.equal(copy(), 1);
    for (const file of [source, target]) assert.equal(await fs.readFile(file, 'utf8'), 'modified');
  });

  it('does not overwrite a name claimed after planning, even inside the copy call', async (t) => {
    await fs.writeFile(source, 'original');
    stopAfterCopy(t, () => fs.writeFile(target, 'existing', { flag: 'wx' }));
    await assert.rejects(moveEntry(source, target), /exist/i);
    assert.equal(await check(), 'changed');
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    assert.equal(await fs.readFile(target, 'utf8'), 'existing');
  });

  it('rechecks permissions before reading and never follows a redirected parent', async (t) => {
    await fs.writeFile(source, 'original');
    stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    t.mock.restoreAll();
    setAllowedRoots([]);
    await initMetadataRetries(profile);
    const open = t.mock.method(fs, 'open');
    assert.equal(await check(), 'unavailable');
    assert.equal(metadataRetryList().items[0].target, 'copy');
    setAllowedRoots([from, to]);
    setReadOnlyRoots([from]);
    assert.equal(await check(), 'unavailable');
    assert.equal(open.mock.callCount(), 0);
    setReadOnlyRoots([]);
    assert.equal(await check(), 'owned');
    await fs.rename(to, to + '-old');
    await fs.symlink(to + '-old', to, 'junction');
    assert.notEqual(await check(), 'owned');
    assert.ok(existsSync(source));
  });

  it('protects newly added files and blocks a second move of a child in a pending directory', async (t) => {
    await fs.mkdir(source);
    const child = path.join(source, 'child');
    await fs.writeFile(child, 'original');
    const copy = stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    await initMetadataRetries(profile);
    assert.equal(await check(), 'owned');
    await assert.rejects(moveEntry(child, path.join(to, 'another')), /Interrupted move/);
    await fs.writeFile(path.join(target, 'new'), 'user');
    assert.equal(await check(), 'changed');
    await discardMetadataRetry(listMetadataRetries()[0].id);
    assert.equal(await fs.readFile(path.join(target, 'new'), 'utf8'), 'user');
    assert.equal(await fs.readFile(child, 'utf8'), 'original');
    assert.equal(copy(), 1);
  });

  it('preserves Windows named streams and detects changes before cleanup', {
    skip: process.platform !== 'win32',
  }, async (t) => {
    await fs.writeFile(source, 'original');
    try {
      await fs.writeFile(source + ':whale-test', 'user stream', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EINVAL') return t.skip('volume lacks named streams');
      throw error;
    }
    stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    await initMetadataRetries(profile);
    assert.equal(await fs.readFile(target + ':whale-test', 'utf8'), 'user stream');
    assert.equal(await check(), 'owned');
    await fs.writeFile(target + ':whale-test', 'replacement');
    assert.equal(await check(), 'changed');
    assert.equal(await resumeMoveCleanup(listMetadataRetries()[0].id, [], async () => true), null);
    assert.equal(await fs.readFile(source + ':whale-test', 'utf8'), 'user stream');
  });

  it('refuses path traversal, forged identities, missing digests and replay as a cleanup', async (t) => {
    await fs.writeFile(source, 'original');
    stopAfterCopy(t);
    await assert.rejects(moveEntry(source, target), /copy interrupted/);
    const raw = await readQueue();
    for (const invalid of ['relative', 'targetId', 'digest', 'claim', 'cleanup', 'version', 'empty', 'stamp', 'path', 'downgrade']) {
      const doc = JSON.parse(raw);
      const task = doc.tasks[0];
      const item = task.copyPlan.items[0];
      if (invalid === 'relative') item.relative = '..';
      if (invalid === 'targetId') delete task.targetId;
      if (invalid === 'empty') task.ownership.stamps = [];
      if (invalid === 'stamp') task.ownership.stamps[0] = 'not an identity';
      if (invalid === 'path') task.ownership.file = '../elsewhere';
      if (invalid === 'downgrade') doc.version = 4;
      if (invalid === 'digest') delete item.content;
      if (invalid === 'claim') item.copy = 'f'.repeat(64);
      if (invalid === 'cleanup') task.cleanup = task.copyPlan;
      if (invalid === 'version') doc.version = 3;
      await fs.writeFile(queue, JSON.stringify(doc));
      await initMetadataRetries(profile);
      assert.equal(metadataRetryList().storageError, 'read', invalid);
      assert.deepEqual(listMetadataRetries(), []);
      assert.equal(await readQueue(), JSON.stringify(doc));
    }
    assert.ok(existsSync(source) && existsSync(target));
  });
});
