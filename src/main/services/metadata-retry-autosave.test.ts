import assert from 'node:assert/strict';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setAllowedRoots } from '../allowed-roots';
import { writeSidecar } from '../sidecar';
import { confirmMetadataExit, metadataExitPrompt } from './metadata-retry-exit';
import { copyEntry } from './fs-write';
import {
  captureIdentity, drainMetadataRetries, flushMetadataRetries, initMetadataRetries,
  listMetadataRetries, metadataRetryList, queueTagStamp, setMetadataClosing, setRetryBroadcast,
} from './metadata-retry';

describe('metadata queue automatic persistence', () => {
  let root: string, profile: string, queue: string, source: string, target: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-save-'));
    profile = path.join(root, 'profile');
    queue = path.join(profile, 'metadata-retries.json');
    source = path.join(root, 'source.txt');
    target = path.join(root, 'target.txt');
    await fs.writeFile(source, 'source');
    await fs.writeFile(target, 'target');
    setAllowedRoots([root]);
    await initMetadataRetries(profile);
  });
  afterEach(async () => {
    setMetadataClosing(true);
    setAllowedRoots([]);
    setRetryBroadcast(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  async function enqueue(filePath: string) {
    queueTagStamp({ filePath, add: ['pending'], remove: [] }, [], await captureIdentity(filePath));
    await flushMetadataRetries();
  }

  const diskIds = async () => (JSON.parse(await fs.readFile(queue, 'utf8')).tasks as { id: string }[])
    .map(({ id }) => id);
  const ids = () => listMetadataRetries().map(({ id }) => id);
  async function waitUntil(ready: () => boolean) {
    const deadline = Date.now() + 6_000;
    while (Date.now() < deadline && !ready()) await new Promise((resolve) => setTimeout(resolve, 15));
    assert.ok(ready(), 'queue did not settle');
  }

  it('automatically saves new tasks when a full disk becomes writable, without running them', async (t) => {
    const rename = fs.rename;
    let full = true;
    t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (full && b === queue) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      await rename(a, b);
    });
    await enqueue(source);
    await enqueue(target);
    const expected = ids();
    assert.equal(metadataRetryList().storageError, 'write');
    assert.ok(!existsSync(queue));
    full = false;
    let notified = false;
    setRetryBroadcast(() => { if (!metadataRetryList().storageError) notified = true; });
    await waitUntil(() => notified);
    assert.deepEqual(await diskIds(), expected);
    assert.ok(!existsSync(path.join(root, '.whale')));
    await initMetadataRetries(profile);
    assert.deepEqual(ids(), expected);
    assert.equal(await fs.readFile(target, 'utf8'), 'target');
  });

  it('backs off through repeated permission failures and stops after recovery', async (t) => {
    const open = fs.open;
    let attempts = 0;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      if (path.dirname(String(args[0])) === profile && args[1] === 'wx') {
        attempts++;
        if (attempts <= 2) throw Object.assign(new Error('write denied'), { code: 'EACCES' });
      }
      return open(...args);
    });
    await enqueue(source);
    const expected = ids();
    assert.equal(attempts, 1);
    await waitUntil(() => attempts === 2);
    assert.equal(metadataRetryList().storageError, 'write');
    assert.ok(!existsSync(queue));
    await waitUntil(() => !metadataRetryList().storageError);
    assert.equal(attempts, 3);
    assert.deepEqual(await diskIds(), expected);
    assert.equal(await drainMetadataRetries(), true);
    assert.equal(attempts, 3);
  });

  it('includes work added while the automatic snapshot is in flight', async (t) => {
    const rename = fs.rename;
    let attempt = 0;
    const id = await captureIdentity(target);
    t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue && ++attempt === 1) throw new Error('no space');
      if (b === queue && attempt === 2) {
        queueTagStamp({ filePath: target, add: ['second'], remove: [] }, [], id);
      }
      await rename(a, b);
    });
    await enqueue(source);
    await waitUntil(() => !metadataRetryList().storageError);
    assert.equal(ids().length, 2);
    assert.deepEqual(await diskIds(), ids());
    assert.equal(attempt, 3);
  });

  it('keeps retrying after cancellation and never starts a file operation while deciding', async (t) => {
    const rename = fs.rename;
    const denied = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue) throw new Error('profile read-only');
      await rename(a, b);
    });
    await enqueue(target);
    const expected = ids();
    const another = path.join(root, 'new.txt');
    let asked = 0;
    assert.equal(await confirmMetadataExit(async () => {
      asked++;
      await assert.rejects(copyEntry(source, another), /during shutdown/);
      assert.ok(!existsSync(another));
      return 0;
    }), false);
    assert.equal(asked, 1);
    assert.deepEqual(ids(), expected);
    denied.mock.restore();
    await waitUntil(() => !metadataRetryList().storageError);
    assert.deepEqual(await diskIds(), expected);
    assert.equal((await copyEntry(source, another)).metadataSynced, true);
    assert.equal(await confirmMetadataExit(async () => assert.fail('already saved')), true);
  });

  it('waits for a copy that has not reached the metadata phase before prompting', async (t) => {
    const dir = path.join(root, 'dest');
    await fs.mkdir(path.join(dir, '.whale'), { recursive: true });
    const doc = path.join(dir, '.whale', 'wsd.json');
    await fs.writeFile(doc, '{');
    await writeSidecar(source, { tags: ['important'] });
    const dest = path.join(dir, 'copy.txt');
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue) throw new Error('disk full');
      await rename(a, b);
    });
    const copying = copyEntry(source, dest);
    let prompted = 0;
    const exiting = confirmMetadataExit(async () => {
      prompted++;
      assert.equal(ids().length, 1);
      assert.equal(await fs.readFile(dest, 'utf8'), 'source');
      if (prompted === 2) fault.mock.restore();
      return 1;
    });
    assert.equal((await copying).metadataSynced, false);
    assert.equal(await exiting, true);
    assert.equal(prompted, 2);
    assert.equal(await fs.readFile(doc, 'utf8'), '{');
    const expected = ids();
    await initMetadataRetries(profile);
    assert.deepEqual(ids(), expected);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['.whale', 'copy.txt']);
  });

  it('only permits an explicit discard, even if the native prompt fails', async (t) => {
    await enqueue(source);
    const saved = await fs.readFile(queue, 'utf8');
    const rename = fs.rename;
    t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue) throw new Error('disk full');
      await rename(a, b);
    });
    await enqueue(target);
    await assert.rejects(confirmMetadataExit(async () => { throw new Error('no dialog'); }), /no dialog/);
    assert.equal(await confirmMetadataExit(async () => -1), false);
    assert.equal(await confirmMetadataExit(async () => 2), true);
    assert.equal(await fs.readFile(queue, 'utf8'), saved);
    assert.equal(ids().length, 2);
  });

  it('saves on the final attempt without a prompt when space returns during shutdown', async (t) => {
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue) throw new Error('disk full');
      await rename(a, b);
    });
    await enqueue(source);
    fault.mock.restore();
    assert.equal(await confirmMetadataExit(async () => assert.fail('no unsaved changes')), true);
    assert.deepEqual(await diskIds(), ids());
    assert.equal(metadataRetryList().storageError, undefined);
  });

  it('does not adopt a different queue after an initial permission error', async (t) => {
    await enqueue(source);
    const open = fs.open;
    const fault = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      if (args[0] === queue) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return open(...args);
    });
    await initMetadataRetries(profile);
    await enqueue(target);
    fault.mock.restore();
    await fs.rename(queue, queue + '.original');
    const replacement = JSON.stringify({ version: 2, tasks: [] });
    await fs.writeFile(queue, replacement);
    assert.equal(await drainMetadataRetries(), false);
    assert.equal(metadataRetryList().storageError, 'read');
    assert.equal(await fs.readFile(queue, 'utf8'), replacement);
    assert.equal(ids().length, 1);
  });

  it('does not let old timers save into a later session', async (t) => {
    const rename = fs.rename;
    const fault = t.mock.method(fs, 'rename', async (a: string, b: string) => {
      if (b === queue) throw new Error('old queue full');
      await rename(a, b);
    });
    await enqueue(target);
    fault.mock.restore();
    const next = path.join(root, 'later');
    await initMetadataRetries(next);
    queueTagStamp({ filePath: target, add: ['new'], remove: [] }, [], await captureIdentity(target));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.ok(!existsSync(queue));
    assert.ok(!existsSync(path.join(next, 'metadata-retries.json')));
  });

  it('keeps the non-destructive choice as both default and Escape in every native locale', () => {
    const locales = ['zh-CN', 'zh-Hant', 'ja-JP', 'ko-KR', 'en-US'];
    const prompts = locales.map(metadataExitPrompt);
    assert.equal(new Set(prompts.map((p) => p.message)).size, 5);
    for (const prompt of prompts) {
      assert.equal(prompt.cancelId, 0);
      assert.equal(prompt.defaultId, 0);
      assert.equal(prompt.buttons?.length, 3);
    }
  });

  it('returns an unsuccessful drain only for actual unsaved work', async () => {
    await fs.writeFile(queue, '{');
    await initMetadataRetries(profile);
    assert.equal(await drainMetadataRetries(), true);
    await enqueue(source);
    assert.equal(await drainMetadataRetries(), false);
    assert.equal(await fs.readFile(queue, 'utf8'), '{');
    assert.equal(ids().length, 1);
    assert.ok(metadataRetryList().storageError);
  });

  it('merges previously unreadable tasks with new work once profile permissions return', async (t) => {
    await enqueue(source);
    const first = ids()[0];
    const open = fs.open;
    let denied = true;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      if (denied && args[0] === queue) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return open(...args);
    });
    await initMetadataRetries(profile);
    await enqueue(target);
    assert.equal(metadataRetryList().storageError, 'read');
    const second = ids()[0];
    denied = false;
    await waitUntil(() => !metadataRetryList().storageError);
    assert.deepEqual((await diskIds()).sort(), [first, second].sort());
    await initMetadataRetries(profile);
    assert.deepEqual(ids().sort(), [first, second].sort());
    assert.ok(!existsSync(path.join(root, '.whale')));
  });
});
