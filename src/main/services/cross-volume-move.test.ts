import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, promises as fs, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setAllowedRoots, setReadOnlyRoots } from '../allowed-roots';
import { readSidecar, writeSidecar } from '../sidecar';
import { moveEntry } from './fs-write';
import {
  discardMetadataRetry, flushMetadataRetries, initMetadataRetries, listMetadataRetries,
  metadataRetryList, readMetadataRetryList, resumeMoveCleanup, retryMetadata, setMetadataClosing,
} from './metadata-retry';

const confirm = async () => true;
const meta = { tags: ['project'], description: 'original' };

describe('cross-volume move recovery', () => {
  let root: string, profile: string, queue: string, from: string, to: string, source: string, target: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-move-'));
    profile = path.join(root, 'profile');
    queue = path.join(profile, 'metadata-retries.json');
    from = path.join(root, 'from');
    to = path.join(root, 'to');
    await fs.mkdir(from);
    await fs.mkdir(to);
    source = path.join(from, 'original');
    target = path.join(to, 'copy');
    setAllowedRoots([from, to]);
    await initMetadataRetries(profile);
  });

  afterEach(async () => {
    setMetadataClosing(true);
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    await fs.rm(root, { recursive: true, force: true });
  });

  function across(t: TestContext, failSave = () => false) {
    const rename = fs.rename;
    t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (a === source && b === target) throw Object.assign(new Error('cross-volume'), { code: 'EXDEV' });
      if (b === queue && failSave()) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      await rename(a, b);
    });
    const cp = t.mock.method(fs, 'cp');
    const open = t.mock.method(fs, 'open');
    return {
      mock: {
        callCount: () => cp.mock.callCount() + open.mock.calls.filter(({ arguments: args }) => args[1] === 'ax').length,
      },
    };
  }

  async function interrupted(t: TestContext, tree = false) {
    const copy = across(t);
    if (tree) {
      await fs.mkdir(path.join(source, 'nested'), { recursive: true });
      await fs.writeFile(path.join(source, 'nested', 'inside'), 'original');
      await fs.writeFile(path.join(source, 'sibling'), 'other');
    } else await fs.writeFile(source, 'original');
    await writeSidecar(source, meta);
    const unlink = fs.unlink;
    const blocked = t.mock.method(fs, 'unlink', async (p: string) => {
      if (p === source || p.startsWith(source + path.sep)) throw new Error('locked');
      await unlink(p);
    });
    await assert.rejects(moveEntry(source, target), /cleanup incomplete.*locked/);
    blocked.mock.restore();
    await initMetadataRetries(profile);
    const [item] = listMetadataRetries();
    assert.equal(item.cleanupSource, source);
    assert.equal(item.target, target);
    assert.equal(copy.mock.callCount(), tree ? 2 : 1);
    return { id: item.id, copy };
  }

  it('blocks a second move even when concurrent requests have different destinations', async (t) => {
    const copy = across(t);
    await fs.writeFile(source, 'original');
    const first = moveEntry(source, target);
    await assert.rejects(moveEntry(source, path.join(from, 'elsewhere')), /already in progress/);
    assert.ok((await first).metadataSynced);
    assert.equal(copy.mock.callCount(), 1);
  });

  it('requires separate approval, excludes batch retries and claims a cleanup only once', async (t) => {
    const { id, copy } = await interrupted(t);
    assert.deepEqual(await retryMetadata([id], []), []);
    assert.equal(await resumeMoveCleanup(id, [], async () => false), null);
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    assert.deepEqual(await readSidecar(source), meta);
    assert.equal(await readSidecar(target), null);
    await assert.rejects(moveEntry(source, target + '.another'), /already copied/);
    const pending = resumeMoveCleanup(id, [], async (a, b) => {
      assert.equal(a, source);
      assert.equal(b, target);
      return true;
    });
    assert.equal(await resumeMoveCleanup(id, [], confirm), null);
    assert.deepEqual(await pending, { source, target, metadataSynced: true });
    assert.equal(await resumeMoveCleanup(id, [], confirm), null);
    assert.equal(copy.mock.callCount(), 1);
    assert.ok(!existsSync(source));
    assert.equal(await fs.readFile(target, 'utf8'), 'original');
    assert.deepEqual(await readSidecar(target), meta);
    assert.equal(await readSidecar(source), null);
    await initMetadataRetries(profile);
    assert.deepEqual(listMetadataRetries(), []);
  });

  for (const reason of ['source', 'target', 'both', 'replace source', 'replace target', 'missing target',
    'read-only source', 'read-only target', 'revoked', 'redirect', 'wrong digest']) {
    it('preserves surviving files on ' + reason + ' conflict', async (t) => {
      const { id, copy } = await interrupted(t);
      if (reason === 'source' || reason === 'both') await fs.writeFile(source, 'modified');
      if (reason === 'target' || reason === 'both') await fs.writeFile(target, 'modified');
      if (reason.startsWith('replace')) {
        const file = reason.endsWith('source') ? source : target;
        await fs.rename(file, file + '.old');
        await fs.writeFile(file, 'original');
      }
      if (reason === 'missing target') await fs.unlink(target);
      if (reason === 'read-only source') setReadOnlyRoots([from]);
      if (reason === 'read-only target') setReadOnlyRoots([to]);
      if (reason === 'revoked') {
        setAllowedRoots([to]);
        assert.equal(metadataRetryList().items[0].cleanupSource, 'original');
      }
      if (reason === 'redirect') {
        await fs.rename(from, from + '-new');
        await fs.symlink(from + '-new', from, 'junction');
      }
      if (reason === 'wrong digest') {
        const doc = JSON.parse(await fs.readFile(queue, 'utf8'));
        doc.tasks[0].cleanup.items[0].content = '0'.repeat(64);
        await fs.writeFile(queue, JSON.stringify(doc));
        await initMetadataRetries(profile);
      }
      await assert.rejects(resumeMoveCleanup(id, [], confirm));
      assert.equal(copy.mock.callCount(), 1);
      assert.equal(listMetadataRetries()[0].id, id);
      await discardMetadataRetry(id);
      assert.equal(await fs.readFile(source, 'utf8'), ['both', 'source'].includes(reason) ? 'modified' : 'original');
      assert.equal(existsSync(target), reason !== 'missing target');
      assert.deepEqual(listMetadataRetries(), []);
    });
  }

  it('checks the entire tree before removing any siblings and keeps new entries', async (t) => {
    const { id } = await interrupted(t, true);
    const extra = path.join(source, 'nested', 'new');
    await fs.writeFile(extra, 'user edit');
    await assert.rejects(resumeMoveCleanup(id, [], confirm), /changed/);
    assert.equal(await fs.readFile(extra, 'utf8'), 'user edit');
    assert.ok(existsSync(path.join(source, 'sibling')));
    await fs.unlink(extra);
    await fs.writeFile(path.join(target, 'nested', 'inside'), 'modified');
    await assert.rejects(resumeMoveCleanup(id, [], confirm), /changed/);
    assert.ok(existsSync(path.join(source, 'sibling')));
    assert.ok(existsSync(path.join(source, 'nested', 'inside')));
  });

  it('keeps the original if the verified copy cannot be flushed', async (t) => {
    const copy = across(t);
    await fs.writeFile(source, 'original');
    const open = fs.open;
    const fault = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      if (args[0] === target) {
        t.mock.method(handle, 'sync', async () => { throw new Error('flush failed'); });
      }
      return handle;
    });
    await assert.rejects(moveEntry(source, target), /flush failed/);
    fault.mock.restore();
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    await initMetadataRetries(profile);
    assert.ok((await resumeMoveCleanup(listMetadataRetries()[0].id, [], confirm))?.metadataSynced);
    assert.equal(copy.mock.callCount(), 1);
    assert.ok(!existsSync(source));
  });

  it('resumes at a parent directory after its last child was removed', async (t) => {
    const copy = across(t);
    await fs.mkdir(path.join(source, 'dir'), { recursive: true });
    await fs.writeFile(path.join(source, 'dir', 'file'), 'original');
    const rmdir = fs.rmdir;
    const fault = t.mock.method(fs, 'rmdir', async (p: string) => {
      if (p === source) throw new Error('directory locked');
      return rmdir(p);
    });
    await assert.rejects(moveEntry(source, target), /directory locked/);
    fault.mock.restore();
    assert.deepEqual(await fs.readdir(source), []);
    await initMetadataRetries(profile);
    assert.ok((await resumeMoveCleanup(listMetadataRetries()[0].id, [], confirm))?.metadataSynced);
    assert.equal(copy.mock.callCount(), 1);
    assert.equal(await fs.readFile(path.join(target, 'dir', 'file'), 'utf8'), 'original');
    assert.ok(!existsSync(source));
  });

  it('never creates a destination if the initial plan cannot be saved', async (t) => {
    let fail = true;
    const copy = across(t, () => fail);
    await fs.writeFile(source, 'original');
    await assert.rejects(moveEntry(source, target), /Cannot persist move manifest/);
    assert.equal(metadataRetryList().storageError, 'write');
    assert.ok(existsSync(source) && !existsSync(target));
    fail = false;
    await flushMetadataRetries();
    await initMetadataRetries(profile);
    const [task] = (await readMetadataRetryList()).items;
    assert.equal(task.copyCheck, 'missing');
    assert.equal(await resumeMoveCleanup(task.id, [], confirm), null);
    assert.deepEqual(await retryMetadata([task.id], []), []);
    assert.equal(copy.mock.callCount(), 0);
    assert.ok(existsSync(source) && !existsSync(target));
  });

  it('retains both files if saving destination identities fails, even after saving recovers', async (t) => {
    let fail = true;
    const copy = across(t, () => fail && existsSync(target) && statSync(target).size > 0);
    await fs.writeFile(source, 'original');
    await assert.rejects(moveEntry(source, target), /Cannot persist move manifest/);
    assert.equal(metadataRetryList().storageError, 'write');
    assert.ok(existsSync(source) && existsSync(target));
    assert.ok(JSON.parse(await fs.readFile(queue, 'utf8')).tasks[0].copyPlan);
    fail = false;
    await flushMetadataRetries();
    await initMetadataRetries(profile);
    assert.ok(existsSync(source));
    const [task] = listMetadataRetries();
    assert.equal(task.cleanupSource, source);
    assert.ok((await resumeMoveCleanup(task.id, [], confirm))?.metadataSynced);
    assert.equal(copy.mock.callCount(), 1);
    assert.ok(!existsSync(source));
  });

  it('only retries metadata after removal succeeded but the sidecar write failed', async (t) => {
    const { id, copy } = await interrupted(t);
    const file = path.join(to, '.whale', 'wsd.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{');
    assert.equal((await resumeMoveCleanup(id, [], confirm))?.metadataSynced, false);
    assert.ok(!existsSync(source));
    await initMetadataRetries(profile);
    assert.equal(listMetadataRetries()[0].cleanupSource, undefined);
    assert.equal(await resumeMoveCleanup(id, [], confirm), null);
    await fs.unlink(file);
    assert.deepEqual(await retryMetadata([id], []), [target]);
    assert.deepEqual(await readSidecar(target), meta);
    assert.equal(copy.mock.callCount(), 1);
  });

  it('rejects a malformed journal without acting on any file paths', async (t) => {
    await interrupted(t, true);
    const raw = await fs.readFile(queue, 'utf8');
    for (const fault of ['escape', 'duplicate', 'version', 'kind', 'digest']) {
      const doc = JSON.parse(raw);
      const { cleanup, transfer } = doc.tasks[0];
      if (fault === 'escape') cleanup.items[1].relative = path.join('..', 'outside');
      if (fault === 'duplicate') cleanup.items.push(cleanup.items[1]);
      if (fault === 'version') doc.version = 2;
      if (fault === 'kind') transfer.kind = 'copy';
      if (fault === 'digest') cleanup.items[0].copy = '';
      await fs.writeFile(queue, JSON.stringify(doc));
      await initMetadataRetries(profile);
      assert.equal(metadataRetryList().storageError, 'read', fault);
      assert.deepEqual(listMetadataRetries(), []);
      assert.equal(await fs.readFile(queue, 'utf8'), JSON.stringify(doc));
      assert.ok(existsSync(source) && existsSync(target));
    }
  });

  // Terminate at a real unlink, with no JS finally, second journal save or
  // before-quit drain. The remaining tree is the only progress indicator.
  for (const scenario of ['partial', 'last', 'changed copy', 'recreated source']) {
    it('recovers after abrupt exit at unlink: ' + scenario, async () => {
      const tree = scenario === 'partial' || scenario === 'changed copy';
      if (tree) {
        await fs.mkdir(path.join(source, 'dir'), { recursive: true });
        for (const name of ['a', 'b']) await fs.writeFile(path.join(source, 'dir', name), name);
      } else await fs.writeFile(source, 'original');
      await writeSidecar(source, meta);
      const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await promisify(execFile)(process.execPath, [
        '-r', require.resolve('ts-node/register/transpile-only'), '-e', `
          const [roots, queue, service, profile, from, to, source, target] = process.argv.slice(1);
          const fs = require('node:fs');
          const path = require('node:path');
          require(roots).setAllowedRoots([from, to]);
          const api = require(queue);
          const writer = require(service);
          const { rename, unlink } = fs.promises;
          fs.promises.rename = async (a, b) => {
            if (a === source && b === target) throw Object.assign(new Error(), { code: 'EXDEV' });
            await rename(a, b);
          };
          fs.promises.unlink = async p => {
            await unlink(p);
            if (p === source || p.startsWith(source + path.sep)) {
              fs.writeSync(1, 'interrupted');
              process.exit(0);
            }
          };
          api.initMetadataRetries(profile).then(() => writer.moveEntry(source, target))
            .then(() => { process.exitCode = 2; });
        `,
        require.resolve('../allowed-roots'), require.resolve('./metadata-retry'), require.resolve('./fs-write'),
        profile, from, to, source, target,
      ], { env, windowsHide: true, timeout: 60_000 });
      assert.equal(stdout, 'interrupted');
      await initMetadataRetries(profile);
      const [task] = listMetadataRetries();
      assert.equal(task.cleanupSource, source);
      assert.equal(existsSync(source), tree);
      if (tree) {
        const files = await fs.readdir(path.join(source, 'dir'));
        assert.equal(files.length, 1);
        if (scenario === 'changed copy') {
          const removed = files[0] === 'a' ? 'b' : 'a';
          await fs.writeFile(path.join(target, 'dir', removed), 'changed');
          await assert.rejects(resumeMoveCleanup(task.id, [], confirm), /changed/);
          assert.deepEqual(await fs.readdir(path.join(source, 'dir')), files);
          return;
        }
      }
      if (scenario === 'recreated source') {
        await fs.writeFile(source, 'new');
        await assert.rejects(resumeMoveCleanup(task.id, [], confirm));
        assert.equal(await fs.readFile(source, 'utf8'), 'new');
        return;
      }
      assert.ok((await resumeMoveCleanup(task.id, [], confirm))?.metadataSynced);
      assert.ok(!existsSync(source));
      assert.deepEqual(await readSidecar(target), meta);
      assert.deepEqual(listMetadataRetries(), []);
      if (tree) assert.deepEqual((await fs.readdir(path.join(target, 'dir'))).sort(), ['a', 'b']);
    });
  }
});
