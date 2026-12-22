import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp } from 'fs';
import { createRequire } from 'module';

const require_ = createRequire(__filename);
const hostId = require_.resolve('./index-worker-host');
const moduleId = require_.resolve('./index-write-sync');
const savedHost = require_.cache[hostId];
const savedModule = require_.cache[moduleId];
const calls: { op: string; arg: unknown }[] = [];
let failNext = false;
let root = '';
let otherRoot = '';
let syncIndexAfterWrite!: typeof import('./index-write-sync').syncIndexAfterWrite;

before(async () => {
  delete require_.cache[moduleId];
  require_.cache[hostId] = {
    id: hostId,
    filename: hostId,
    loaded: true,
    exports: {
      request: async (op: string, arg: unknown) => {
        calls.push({ op, arg });
        if (failNext) {
          failNext = false;
          throw new Error('worker unavailable');
        }
        return { count: 1 };
      },
    },
  } as NodeJS.Module;
  ({ syncIndexAfterWrite } = require_('./index-write-sync') as typeof import('./index-write-sync'));
  const temp = await fsp.realpath(os.tmpdir());
  root = await fsp.mkdtemp(path.join(temp, 'whale-index-sync-'));
  otherRoot = await fsp.mkdtemp(path.join(temp, 'whale-index-sync-empty-'));
  await fsp.mkdir(path.join(root, '.whale'));
  await fsp.writeFile(path.join(root, '.whale', 'index.db'), 'test placeholder');
});

after(async () => {
  if (savedModule) require_.cache[moduleId] = savedModule;
  else delete require_.cache[moduleId];
  if (savedHost) require_.cache[hostId] = savedHost;
  else delete require_.cache[hostId];
  await Promise.all([
    fsp.rm(root, { recursive: true, force: true }),
    fsp.rm(otherRoot, { recursive: true, force: true }),
  ]);
});

afterEach(() => {
  failNext = false;
});

describe('index write synchronization', () => {
  it('refreshes touched paths only in roots with an existing index', async () => {
    calls.length = 0;
    const file = path.join(root, 'a.txt');
    const secondFile = path.join(root, 'a2.txt');
    await fsp.writeFile(file, 'a');
    await fsp.writeFile(secondFile, 'a2');
    const otherFile = path.join(otherRoot, 'b.txt');
    await fsp.writeFile(otherFile, 'b');
    const outside = path.join(root, '..', 'outside.txt');
    const result = await syncIndexAfterWrite(
      [file, secondFile, otherFile, outside],
      [root, otherRoot]
    );
    assert.deepEqual(result, [{ rootPath: root, status: 'refreshed', paths: 2 }]);
    assert.deepEqual(calls, [
      {
        op: 'index:refreshPaths',
        arg: { rootPath: root, paths: ['a.txt', 'a2.txt'] },
      },
    ]);
  });

  it('reports a failed refresh without losing the write result', async () => {
    calls.length = 0;
    failNext = true;
    const file = path.join(root, 'a.txt');
    const result = await syncIndexAfterWrite([file], [root]);
    failNext = false;
    assert.equal(result[0]?.status, 'error');
    assert.match(result[0]?.error ?? '', /worker unavailable/);
    assert.equal(calls.length, 1);
  });
});
