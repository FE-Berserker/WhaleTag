import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setAllowedRoots } from '../allowed-roots';
import { readSidecar, writeSidecar } from '../sidecar';
import { copyEntry, moveEntry, renameEntry } from './fs-write';
import {
  captureIdentity, flushMetadataRetries, initMetadataRetries, listMetadataRetries,
  metadataRetryList, queueTagStamp, retryMetadata,
} from './metadata-retry';

const workflow = ['draft', 'review', 'done'];
const sidecar = (dir: string) => path.join(dir, '.whale', 'wsd.json');
const retry = () => retryMetadata(listMetadataRetries().map((t) => t.id), workflow);

// Exit the isolated writer at the actual rename, bypassing JS finally blocks,
// lock release, queue updates and the app's normal before-quit drain.
async function interrupt(profile: string, root: string, dir: string, when: 'before' | 'after') {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_TEST_CONTEXT;
  const { stdout } = await promisify(execFile)(process.execPath, [
    '-r', require.resolve('ts-node/register/transpile-only'), '-e', `
      const [roots, queue, root, profile, wsd, when] = process.argv.slice(1);
      const fs = require('node:fs');
      require(roots).setAllowedRoots([root]);
      const api = require(queue);
      const rename = fs.promises.rename;
      function stop() { fs.writeSync(1, 'interrupted'); process.exit(0); }
      fs.promises.rename = async (a, b) => {
        if (b === wsd && when === 'before') stop();
        await rename(a, b);
        if (b === wsd && when === 'after') stop();
      };
      api.initMetadataRetries(profile).then(() =>
        api.retryMetadata(api.listMetadataRetries().map(t => t.id), ['draft', 'review', 'done'])
      ).then(() => { process.exitCode = 2; });
    `,
    require.resolve('../allowed-roots'), require.resolve('./metadata-retry'),
    root, profile, sidecar(dir), when,
  ], { env, windowsHide: true, timeout: 60_000 });
  assert.equal(stdout, 'interrupted');
  await initMetadataRetries(profile);
}

describe('metadata retry fault boundaries', () => {
  let root: string, profile: string, dest: string, source: string, target: string, queue: string;
  const meta = { tags: ['project', 'review'], description: 'original' };
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-interruption-'));
    profile = path.join(root, 'profile');
    queue = path.join(profile, 'metadata-retries.json');
    dest = path.join(root, 'dest');
    source = path.join(root, 'source.txt');
    target = path.join(dest, 'result.txt');
    setAllowedRoots([root]);
    await fs.mkdir(path.join(dest, '.whale'), { recursive: true });
    await fs.writeFile(source, 'contents');
    await writeSidecar(source, meta);
    await fs.writeFile(sidecar(dest), '{');
    await initMetadataRetries(profile);
  });
  afterEach(async () => {
    setAllowedRoots([]);
    await fs.rm(root, { recursive: true, force: true });
  });

  async function stamp(filePath: string) {
    queueTagStamp({ filePath, add: ['review'], remove: [] }, workflow, await captureIdentity(filePath));
    await flushMetadataRetries();
  }

  it('can resume an interrupted write before rename with no existing aggregate', async () => {
    await copyEntry(source, target);
    await fs.unlink(sidecar(dest));
    await interrupt(profile, root, dest, 'before');
    assert.ok(!existsSync(sidecar(dest)));
    assert.deepEqual(await retry(), [target]);
    assert.deepEqual(await readSidecar(target), meta);
    assert.equal(await fs.readFile(target, 'utf8'), 'contents');
  });

  it('recognizes an already committed move and only cleans up the source', async () => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    await interrupt(profile, root, dest, 'after');
    const before = await fs.stat(sidecar(dest), { bigint: true });
    assert.match(await fs.readFile(sidecar(root), 'utf8'), /project/);
    assert.deepEqual(await retry(), [target]);
    const after = await fs.stat(sidecar(dest), { bigint: true });
    assert.equal(after.ino, before.ino);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(await readSidecar(source), null);
    assert.deepEqual(await readSidecar(target), meta);
    assert.ok(!existsSync(source));
  });

  it('does not restore removed tags or descriptions after a committed copy lost its acknowledgement', async () => {
    await copyEntry(source, target);
    await fs.unlink(sidecar(dest));
    await interrupt(profile, root, dest, 'after');
    await writeSidecar(target, { tags: [], description: '' });
    assert.equal(await readSidecar(target), null);
    assert.deepEqual(await retry(), []);
    assert.equal(await readSidecar(target), null);
    assert.equal(listMetadataRetries()[0].status, 'review');
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), []);
    assert.equal(await readSidecar(target), null);
  });

  it('leaves a later workflow choice untouched after an interrupted tag stamp', async () => {
    await writeSidecar(source, { tags: ['project'] });
    await stamp(source);
    await interrupt(profile, root, root, 'after');
    await writeSidecar(source, { tags: ['done', 'manual'] });
    const saved = await fs.readFile(sidecar(root), 'utf8');
    assert.deepEqual(await retry(), []);
    assert.equal(await fs.readFile(sidecar(root), 'utf8'), saved);
    assert.equal(listMetadataRetries()[0].status, 'review');
  });

  it('does not replace a newer exclusive tag when retrying a failed stamp', async () => {
    await stamp(source);
    await writeSidecar(source, { tags: ['done', 'manual'] });
    await initMetadataRetries(profile);
    await retry();
    assert.deepEqual((await readSidecar(source))?.tags, ['done', 'manual']);
  });

  it('keeps a task visible on queue acknowledgement failure and never repeats the write', async (t) => {
    await fs.writeFile(target, 'copy');
    await fs.unlink(sidecar(dest));
    await stamp(target);
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue && existsSync(sidecar(dest))) throw new Error('queue disk full');
      await rename(a, b);
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.equal(listMetadataRetries().length, 1);
    assert.equal(metadataRetryList().storageError, 'write');
    await initMetadataRetries(profile);
    const before = await fs.stat(sidecar(dest), { bigint: true });
    assert.deepEqual(await retry(), [target]);
    assert.equal((await fs.stat(sidecar(dest), { bigint: true })).ino, before.ino);
    await initMetadataRetries(profile);
    assert.deepEqual(listMetadataRetries(), []);
  });

  it('leaves both sides alone if the pre-publication queue write fails', async (t) => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue && JSON.parse(await fs.readFile(a, 'utf8')).tasks[0]?.attempt?.staged) {
        throw new Error('no room to journal the write');
      }
      await rename(a, b);
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.equal(metadataRetryList().storageError, 'write');
    assert.ok(!existsSync(sidecar(dest)));
    assert.match(await fs.readFile(sidecar(root), 'utf8'), /project/);
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), [target]);
    assert.deepEqual(await readSidecar(target), meta);
    assert.equal(await readSidecar(source), null);
  });

  it('does not clean the source if the move checkpoint cannot be saved', async (t) => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue && existsSync(sidecar(dest))) throw new Error('checkpoint failed');
      await rename(a, b);
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.match(await fs.readFile(sidecar(root), 'utf8'), /project/);
    const before = await fs.stat(sidecar(dest), { bigint: true });
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), [target]);
    assert.equal((await fs.stat(sidecar(dest), { bigint: true })).ino, before.ino);
    assert.equal(await readSidecar(source), null);
  });

  it('keeps the source if a previously checkpointed destination disappeared', async (t) => {
    await moveEntry(source, target);
    await fs.unlink(sidecar(dest));
    const remove = fs.rm;
    const fault = t.mock.method(fs, 'rm', async (file: string, options: Parameters<typeof fs.rm>[1]) => {
      if (file === sidecar(root)) throw new Error('cannot remove source');
      await remove(file, options);
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.deepEqual(await readSidecar(target), meta);
    await fs.unlink(sidecar(dest));
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'review');
    assert.match(await fs.readFile(sidecar(root), 'utf8'), /project/);
    assert.ok(!existsSync(sidecar(dest)));
  });

  for (const changed of [false, true]) {
    it('rechecks the original tags after a confirmed failed rename, changed=' + changed, async (t) => {
      await copyEntry(source, target);
      await fs.unlink(sidecar(dest));
      await writeSidecar(target, { tags: ['project', 'manual'] });
      const rename = fs.rename;
      const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
        if (b === sidecar(dest)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        await rename(a, b);
      });
      assert.deepEqual(await retry(), []);
      fault.mock.restore();
      assert.deepEqual(await readSidecar(target), { tags: ['project', 'manual'] });
      if (changed) await writeSidecar(target, { tags: ['manual'] });
      await initMetadataRetries(profile);
      if (changed) {
        assert.deepEqual(await retry(), []);
        assert.equal(listMetadataRetries()[0].status, 'review');
        assert.deepEqual(await readSidecar(target), { tags: ['manual'] });
      } else {
        assert.deepEqual(await retry(), [target]);
        assert.deepEqual(await readSidecar(target), { ...meta, tags: ['project', 'manual', 'review'] });
      }
    });
  }

  it('does not restore a tag removed after staging failed to flush', async (t) => {
    await copyEntry(source, target);
    await fs.unlink(sidecar(dest));
    await writeSidecar(target, { tags: ['project', 'manual'] });
    const open = fs.open;
    let failed = false;
    const fault = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const fd = await open(...args);
      const name = String(args[0]);
      if (path.dirname(name) === path.dirname(sidecar(dest)) && name.endsWith('.tmp')) {
        fd.datasync = async () => {
          failed = true;
          throw new Error('cannot flush sidecar');
        };
      }
      return fd;
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.ok(failed);
    await writeSidecar(target, { tags: ['manual'] });
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), []);
    assert.equal(listMetadataRetries()[0].status, 'review');
    assert.deepEqual(await readSidecar(target), { tags: ['manual'] });
  });

  it('does not overwrite a concurrent edit made during the queue write', async (t) => {
    await copyEntry(source, target);
    await fs.unlink(sidecar(dest));
    const rename = fs.rename;
    const edited = JSON.stringify({ version: 1, files: { 'result.txt': { tags: ['manual'] } } });
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      await rename(a, b);
      if (b === queue && JSON.parse(await fs.readFile(b, 'utf8')).tasks[0]?.attempt?.staged) {
        await fs.writeFile(sidecar(dest), edited);
      }
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    assert.equal(await fs.readFile(sidecar(dest), 'utf8'), edited);
    assert.equal(listMetadataRetries()[0].status, 'review');
  });

  it('recognizes a rename that succeeded despite a lost network response', async (t) => {
    await copyEntry(source, target);
    await fs.unlink(sidecar(dest));
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      await rename(a, b);
      if (b === sidecar(dest)) throw new Error('reply lost');
    });
    assert.deepEqual(await retry(), []);
    fault.mock.restore();
    const before = await fs.stat(sidecar(dest), { bigint: true });
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), [target]);
    assert.equal((await fs.stat(sidecar(dest), { bigint: true })).ino, before.ino);
  });

  it('keeps a legacy interrupted task out of retries while completing a pending sibling', async () => {
    await stamp(source);
    await fs.unlink(sidecar(dest));
    await fs.writeFile(target, 'other');
    await stamp(target);
    const doc = JSON.parse(await fs.readFile(queue, 'utf8'));
    doc.version = 1;
    doc.tasks[0].status = 'running';
    await fs.writeFile(queue, JSON.stringify(doc));
    await initMetadataRetries(profile);
    assert.equal(listMetadataRetries()[0].status, 'review');
    const before = await fs.readFile(sidecar(root), 'utf8');
    assert.deepEqual(await retry(), [target]);
    await initMetadataRetries(profile);
    assert.equal(listMetadataRetries().length, 1);
    assert.equal(listMetadataRetries()[0].status, 'review');
    assert.deepEqual(await retry(), []);
    assert.equal(await fs.readFile(sidecar(root), 'utf8'), before);
  });

  it('only replaces the observed workflow value if it has not changed', async () => {
    const edit = { filePath: source, add: ['done'], remove: [] };
    queueTagStamp(edit, workflow, await captureIdentity(source), meta.tags);
    await flushMetadataRetries();
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), [source]);
    assert.deepEqual(await readSidecar(source), { ...meta, tags: ['project', 'done'] });
    queueTagStamp({ ...edit, add: ['draft'] }, workflow, await captureIdentity(source), ['project', 'done']);
    await flushMetadataRetries();
    await writeSidecar(source, { tags: [] });
    await initMetadataRetries(profile);
    assert.deepEqual(await retry(), []);
    assert.deepEqual((await readSidecar(source))?.tags ?? [], []);
    assert.equal(listMetadataRetries()[0].status, 'review');
  });

  it('does not replay a completed rename after a crash during the next item', async () => {
    const saved = await fs.readFile(sidecar(root));
    await fs.writeFile(sidecar(root), '{');
    const renamed = path.join(root, 'renamed.txt');
    await renameEntry(source, renamed);
    await fs.writeFile(sidecar(root), saved);
    await fs.writeFile(target, 'second');
    await fs.unlink(sidecar(dest));
    await stamp(target);
    await interrupt(profile, root, dest, 'before');
    assert.deepEqual(listMetadataRetries().map((item) => item.target), [target]);
    assert.deepEqual(await readSidecar(renamed), meta);
    assert.deepEqual(await retry(), [target]);
  });
});
