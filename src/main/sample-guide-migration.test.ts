import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { LEGACY_SAMPLE_FILES, samplePackFor } from '../shared/sample-library';
import { setAllowedRoots, setReadOnlyRoots } from './allowed-roots';
import { flushKnownRootsWrites, initKnownRoots, rememberPickedRoot, __resetKnownRootsForTest } from './known-roots';
import { readSidecar, writeSidecar } from './sidecar';
import { initGuideRecovery, migrateGuide, recoverRegisteredSampleGuides, recoverSampleGuides } from './sample-guide-migration';

const pack = samplePackFor('en');
const { from, to } = LEGACY_SAMPLE_FILES.en[0];
const file = pack.files.find((item) => item.path === to)!;
const meta = { tags: ['my own tag'], description: 'private description' };
const { promises: fsp } = fs;

describe('legacy guide recovery', () => {
  let base: string, root: string, profile: string, source: string, target: string, aggregate: string;
  beforeEach(async () => {
    base = await fsp.mkdtemp(path.join(fs.realpathSync.native(os.tmpdir()), 'whale-guide-'));
    profile = path.join(base, 'profile');
    root = path.join(base, pack.folderName);
    source = path.join(root, from);
    target = path.join(root, to);
    aggregate = path.join(root, '.whale', 'wsd.json');
    await fsp.mkdir(path.dirname(source), { recursive: true });
    await fsp.mkdir(path.dirname(aggregate));
    await fsp.mkdir(profile);
    await fsp.writeFile(source, file.content);
    await writeSidecar(source, meta);
    initGuideRecovery(profile);
    initKnownRoots(profile);
    rememberPickedRoot(root);
    await flushKnownRootsWrites();
  });

  afterEach(async () => {
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    __resetKnownRootsForTest();
    await fsp.rm(base, { recursive: true, force: true });
  });

  const journals = () => fs.readdirSync(profile).filter((name) => /^guide-.*\.json$/.test(name));
  const recover = () => recoverSampleGuides(root, 'en');

  async function pause(t: TestContext, afterTags = false) {
    const link = fsp.link;
    const stop = afterTags
      ? t.mock.method(fs, 'unlinkSync', (at: fs.PathLike) => {
        if (at === source) throw new Error('stop before unlink');
        throw new Error('unexpected unlink');
      })
      : t.mock.method(fsp, 'link', async (...args: Parameters<typeof link>) => {
        await link(...args);
        if (args[1] === target) throw new Error('stop after link');
      });
    try {
      await assert.rejects(migrateGuide(root, from, file), /stop /);
    } finally {
      stop.mock.restore();
    }
    assert.equal(fs.statSync(source).nlink, 2);
    assert.equal(journals().length, 1);
    const text = fs.readFileSync(path.join(profile, journals()[0]), 'utf8');
    assert.ok(!text.includes('private description') && !text.includes('my own tag') && !text.includes('Welcome.md'));
    initGuideRecovery(profile);
  }

  // Stop a separate process at the real filesystem call. No finally block
  // or app shutdown hook can finish the operation on behalf of the test.
  for (const at of ['linked', 'staged', 'published', 'unlinked', 'retired']) {
    it('resumes once after process exit at ' + at, async () => {
      const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await promisify(execFile)(process.execPath, [
        '-r', require.resolve('ts-node/register/transpile-only'), '-e', `
          const [modulePath, packs, profile, root, from, to, target, source, aggregate, at] = process.argv.slice(1);
          const fs = require('node:fs');
          const { link, rename, unlink } = fs.promises;
          const unlinkSync = fs.unlinkSync;
          const stop = () => { fs.writeSync(1, 'stopped'); process.exit(0); };
          const worker = require(modulePath);
          worker.initGuideRecovery(profile);
          const file = require(packs).samplePackFor('en').files.find(f => f.path === to);
          fs.promises.link = async (...args) => {
            await link(...args);
            if (args[1] === target && at === 'linked') stop();
          };
          fs.promises.rename = async (...args) => {
            if (args[1] === aggregate && at === 'staged') stop();
            await rename(...args);
            if (args[1] === aggregate && at === 'published') stop();
          };
          fs.unlinkSync = (name) => {
            unlinkSync(name);
            if (name === source && at === 'unlinked') stop();
          };
          fs.promises.unlink = async (name) => {
            if (at === 'retired' && name.startsWith(profile) && name.endsWith('.json')) stop();
            await unlink(name);
          };
          worker.migrateGuide(root, from, file).then(() => { process.exitCode = 2; });
        `, require.resolve('./sample-guide-migration'), require.resolve('../shared/sample-library'),
        profile, root, from, to, target, source, aggregate, at,
      ], { env, windowsHide: true, timeout: 60000 });
      assert.equal(stdout, 'stopped');
      assert.equal(journals().length, 1);
      const id = fs.statSync(target, { bigint: true }).ino;
      setAllowedRoots([root]);
      await Promise.all([recoverRegisteredSampleGuides([root]), recoverRegisteredSampleGuides([root])]);
      assert.ok(!fs.existsSync(source));
      assert.ok(!fs.existsSync(path.dirname(source)));
      assert.equal(fs.statSync(target, { bigint: true }).ino, id);
      assert.equal(fs.statSync(target).nlink, 1);
      assert.equal(fs.readFileSync(target, 'utf8'), file.content);
      assert.deepEqual(await readSidecar(target), meta);
      assert.deepEqual(journals(), []);
      assert.equal(await recover(), 0);
      assert.ok(!fs.existsSync(path.join(root, pack.files[1].path)), 'no unrelated sample writes');
    });
  }

  it('does nothing to an identical pair without a private record', async () => {
    await fsp.link(source, target);
    await writeSidecar(target, meta);
    assert.equal(await recover(), 0);
    assert.equal(fs.statSync(source).nlink, 2);
    assert.deepEqual(await readSidecar(source), meta);
    assert.deepEqual(await readSidecar(target), meta);
  });

  it('never adopts a competing link after an exclusive publish collision', async (t) => {
    const link = fsp.link;
    t.mock.method(fsp, 'link', async (...args: Parameters<typeof link>) => {
      if (args[1] === target) await link(source, target);
      await link(...args);
    });
    await assert.rejects(migrateGuide(root, from, file), { code: 'EEXIST' });
    assert.deepEqual(journals(), []);
    assert.equal(await recover(), 0);
    assert.equal(fs.statSync(source).nlink, 2);
    assert.deepEqual(await readSidecar(source), meta);
    assert.equal(await readSidecar(target), null);
  });

  it('recovers an untagged note without inventing default tags', async (t) => {
    await writeSidecar(source, { tags: [], description: '' });
    await pause(t);
    assert.equal(await recover(), 1);
    assert.equal(await readSidecar(target), null);
    assert.ok(!fs.existsSync(source));
    assert.deepEqual(journals(), []);
  });

  it('does not create a missing target or remove the only remaining guide', async (t) => {
    await pause(t, true);
    await fsp.unlink(target);
    await assert.rejects(recover(), /changed/);
    assert.equal(fs.readFileSync(source, 'utf8'), file.content);
    assert.deepEqual(await readSidecar(source), meta);
    assert.ok(!fs.existsSync(target));
  });

  it('stops after tag publication if permission changes and continues when writable', async (t) => {
    const rename = fsp.rename;
    const change = t.mock.method(fsp, 'rename', async (...args: Parameters<typeof rename>) => {
      await rename(...args);
      if (args[1] === aggregate) setReadOnlyRoots([root]);
    });
    await assert.rejects(migrateGuide(root, from, file), /read-only/);
    change.mock.restore();
    assert.equal(fs.statSync(source).nlink, 2);
    const before = fs.readFileSync(aggregate);
    setReadOnlyRoots([]);
    assert.equal(await recover(), 1);
    assert.deepEqual(fs.readFileSync(aggregate), before);
    assert.deepEqual(await readSidecar(target), meta);
    assert.deepEqual(journals(), []);
  });

  it('stops before linking if the initial durable record fails', async (t) => {
    const rename = fsp.rename;
    t.mock.method(fsp, 'rename', async (...args: Parameters<typeof rename>) => {
      if (path.dirname(String(args[1])) === profile) throw new Error('disk full');
      await rename(...args);
    });
    await assert.rejects(migrateGuide(root, from, file), /disk full/);
    assert.ok(!fs.existsSync(target));
    assert.equal(fs.statSync(source).nlink, 1);
    assert.deepEqual(await readSidecar(source), meta);
  });

  it('retries a proven failed metadata write without creating another link', async (t) => {
    const rename = fsp.rename;
    const fail = t.mock.method(fsp, 'rename', async (...args: Parameters<typeof rename>) => {
      if (args[1] === aggregate) throw new Error('disk full');
      await rename(...args);
    });
    await assert.rejects(migrateGuide(root, from, file), /disk full/);
    fail.mock.restore();
    const link = t.mock.method(fsp, 'link');
    assert.equal(await recover(), 1);
    assert.equal(link.mock.calls.length, 0);
    assert.deepEqual(await readSidecar(target), meta);
    assert.ok(!fs.existsSync(source));
  });

  for (const conflict of ['source metadata', 'target metadata', 'cleared target', 'same tags re-applied']) {
    it('does not erase or reinstate later edits to ' + conflict, async (t) => {
      const beforePublish = conflict === 'source metadata';
      await pause(t, !beforePublish);
      const changed = { tags: ['later'], description: 'user edit' };
      if (conflict === 'cleared target') await writeSidecar(target, { tags: [], description: '' });
      else if (conflict === 'same tags re-applied') await writeSidecar(target, meta);
      else await writeSidecar(beforePublish ? source : target, changed);
      const a = await readSidecar(source);
      const b = await readSidecar(target);
      await assert.rejects(recover(), /changed|repeated/);
      assert.equal(fs.statSync(source).nlink, 2);
      assert.deepEqual(await readSidecar(source), a);
      assert.deepEqual(await readSidecar(target), b);
      assert.equal(journals().length, 1);
    });
  }

  for (const change of ['contents', 'source', 'target', 'extra link', 'record', 'checksum']) {
    it('preserves both names on a change to ' + change, async (t) => {
      await pause(t);
      if (change === 'contents') await fsp.writeFile(target, 'later edit');
      else if (change === 'extra link') await fsp.link(target, path.join(root, 'third'));
      else if (change === 'checksum') {
        const name = path.join(profile, journals()[0]);
        const data = JSON.parse(fs.readFileSync(name, 'utf8'));
        await fsp.writeFile(name, JSON.stringify({ ...data, retiring: true }));
      }
      else if (change === 'record') await fsp.writeFile(path.join(profile, journals()[0]), '{');
      else {
        const name = change === 'source' ? source : target;
        await fsp.unlink(name);
        await fsp.writeFile(name, file.content, { flag: 'wx' });
      }
      await assert.rejects(recover());
      assert.equal(fs.readFileSync(source, 'utf8'), change === 'contents' ? 'later edit' : file.content);
      assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(source, 'utf8'));
      assert.deepEqual(await readSidecar(source), meta);
      assert.equal(await readSidecar(target), null);
    });
  }

  it('waits for an authorized writable root and preserves unrelated changes', async (t) => {
    await pause(t);
    const warn = t.mock.method(console, 'warn', () => undefined);
    await recoverRegisteredSampleGuides([root]);
    setAllowedRoots([root]);
    setReadOnlyRoots([root]);
    await recoverRegisteredSampleGuides([root]);
    assert.equal(warn.mock.calls.length, 2);
    assert.equal(fs.statSync(source).nlink, 2);
    assert.equal(await readSidecar(target), null);
    setReadOnlyRoots([]);
    const draft = path.join(path.dirname(source), 'draft.txt');
    await fsp.writeFile(draft, 'unrelated');
    await writeSidecar(draft, { tags: ['keep'] });
    await recoverRegisteredSampleGuides([root]);
    assert.ok(!fs.existsSync(source));
    assert.deepEqual(await readSidecar(target), meta);
    assert.equal(await fsp.readFile(draft, 'utf8'), 'unrelated');
    assert.deepEqual(await readSidecar(draft), { tags: ['keep'] });
  });
});
