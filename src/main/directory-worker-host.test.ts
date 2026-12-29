import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Worker } from 'node:worker_threads';
import { setAllowedRoots } from './allowed-roots';
import { DirectoryWorker } from './directory-worker-host';
import type { DirectoryRequest } from './services/directory-snapshot';

describe('desktop snapshot host', () => {
  let root: string;
  let reader: DirectoryWorker;
  let worker: EventEmitter;
  let requests: DirectoryRequest[];
  const options = { limit: 10001, showHiddenFiles: false };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-snapshot-'));
    setAllowedRoots([root]);
    requests = [];
    worker = Object.assign(new EventEmitter(), {
      unref: () => {},
      postMessage: (job: DirectoryRequest) => requests.push(job),
      terminate: async () => 0,
    });
    reader = new DirectoryWorker(() => worker as Worker);
  });
  afterEach(async () => {
    reader.close();
    setAllowedRoots([]);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('routes overlapping scans by id, disregards late replies and propagates real read errors', async () => {
    const seen: string[] = [];
    const a = reader.snapshot(root, options, (message) => seen.push(message));
    const b = reader.snapshot(root, { tree: true });
    const [first, second] = requests;
    assert.ok(first.preview && !second.preview);
    assert.equal(first.real, realpathSync(root));
    worker.emit('message', { id: second.id, result: 'tree' });
    worker.emit('message', { id: first.id, progress: 'head' });
    worker.emit('message', { id: first.id, error: 'directory disappeared' });
    worker.emit('message', { id: first.id, progress: 'late' });
    await assert.rejects(a, /directory disappeared/);
    assert.equal(await b, 'tree');
    assert.deepEqual(seen, ['head']);
  });

  it('checks the root both before posting and on late results', async () => {
    await assert.rejects(reader.snapshot(path.dirname(root), options), /Refused/);
    assert.equal(requests.length, 0);
    const scan = reader.snapshot(root, options);
    setAllowedRoots([]);
    worker.emit('message', { id: requests[0].id, result: '[]' });
    await assert.rejects(scan, /Refused/);
  });

  it('replaces an interrupted stream and keeps future reads working without the worker', async (t) => {
    t.mock.method(console, 'warn', () => {});
    await fs.writeFile(path.join(root, 'hello.txt'), 'abc');
    const seen: string[] = [];
    const scan = reader.snapshot(root, options, (message) => seen.push(message));
    worker.emit('message', { id: requests[0].id, progress: 'partial' });
    worker.emit('error', new Error('worker unavailable'));
    const rows = JSON.parse(await scan);
    assert.equal(rows[0].name, 'hello.txt');
    assert.equal(rows[0].size, 3);
    assert.deepEqual(seen, ['partial']);
    assert.equal(JSON.parse(await reader.snapshot(root, options))[0].size, 3);
    assert.equal(requests.length, 1);
  });
});
