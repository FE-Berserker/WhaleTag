import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { promises as fs, realpathSync, type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock, type TestContext } from 'node:test';
import { receiptKey, type CollectionRecovery } from '../shared/collection-receipts';
import type { CollectionTagEdit } from '../shared/ipc-types';
import { setAllowedRoots } from './allowed-roots';
import * as tags from './collection-tags';
import * as worker from './index-worker-host';
import { setDriveTypeQueryForTests } from './services/trash-support';
import { readSidecar } from './sidecar';
import { entryIdentity } from './sidecar-identity';
import * as config from './win-share/config';

const profileKey = 'persist:whale-root';
let userData: string;
let root: string;
let id: string;
let storage: typeof import('./persist-storage');
let journal: typeof import('./collection-journal').journalCollectionTags;

before(async () => {
  // persist-storage caches userData on first access. Isolate it for this
  // entire suite, keeping its real atomic writer and disk reads.
  userData = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-journal-'));
  const electron = require.resolve('electron');
  const previous = require.cache[electron];
  require.cache[electron] = {
    loaded: true, exports: { app: { getPath: () => userData } },
  } as NodeJS.Module;
  try {
    storage = await import('./persist-storage');
    journal = (await import('./collection-journal')).journalCollectionTags;
  } finally {
    if (previous) require.cache[electron] = previous;
    else delete require.cache[electron];
  }
  setDriveTypeQueryForTests(async () => 3);
});

beforeEach(async () => {
  id = randomBytes(16).toString('hex');
  root = await fs.mkdtemp(path.join(userData, 'root-'));
  await fs.mkdir(path.join(root, '.whale'));
  await fs.writeFile(path.join(root, '.whale', 'index.db'), 'placeholder');
  await storage.persistDelete(profileKey);
  setAllowedRoots([root]);
  mock.method(config, 'getWinShareConfig', () => ({ users: [], shares: [] }));
  mock.method(worker, 'request', async (_op: string, args: { paths: string[] }) => ({
    count: args.paths.length, incomplete: false,
  }));
});

afterEach(() => mock.restoreAll());

after(async () => {
  setAllowedRoots([]);
  setDriveTypeQueryForTests(null);
  if (userData) await fs.rm(userData, { recursive: true, force: true });
});

async function item(name: string): Promise<CollectionTagEdit> {
  const filePath = path.join(root, name);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, 'abc');
  const stat = await fs.stat(filePath);
  const identity = await entryIdentity(path.dirname(filePath), path.basename(filePath));
  assert.ok(identity);
  return { filePath, identity, mtime: stat.mtime.getTime(), size: stat.size, isDir: false,
    tags: [], add: ['done'], remove: [] };
}

function intent(...edits: CollectionTagEdit[]): CollectionRecovery {
  return {
    version: 1, collectionId: 'collection', locationId: 'location', rootPath: root, operationId: id,
    saved: 0, failures: [], add: [], remove: [], indexErrors: [], uncertain: edits.map((e) => e.filePath),
    ...(edits.length && { proofs: edits.map(({ filePath, identity }) => ({ filePath, identity: identity!, operationId: id })) }),
  };
}

async function checkpoint(...records: CollectionRecovery[]): Promise<void> {
  await storage.persistWrite(profileKey, JSON.stringify({
    savedsearches: JSON.stringify({
      collections: [{ id: 'collection', locationId: 'location', rootPath: root }],
      collectionRecovery: records,
    }),
  }));
}

async function receipt(): Promise<CollectionRecovery> {
  const raw = await storage.persistRead(receiptKey(id));
  assert.ok(raw);
  return JSON.parse(raw);
}

// Inject a disk failure at the actual atomic rename, leaving every sidecar
// commit, temporary file cleanup and subsequent receipt write intact.
function failReceiptRename(t: TestContext, attempt: number | 'all') {
  const rename = fs.rename;
  const target = path.join(userData, 'persist', receiptKey(id) + '.json');
  let writes = 0;
  t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
    if (to === target && (attempt === 'all' || ++writes === attempt)) {
      throw Object.assign(new Error('out of space'), { code: 'ENOSPC' });
    }
    return rename(from, to);
  });
  return t.mock.method(console, 'error', () => undefined);
}

describe('collection write journal', () => {
  it('requires a unique, saved profile checkpoint covering the entire request before writing', async (t) => {
    const a = await item('A/same.txt');
    const b = await item('B/same.txt');
    const writes = t.mock.method(tags, 'editCollectionTags');
    const pending = intent(a, b);
    const refused = async () => {
      const results = await journal(root, [a, b], [], id);
      assert.deepEqual(results.map((r) => r.filePath), [a.filePath, b.filePath]);
      assert.ok(results.every((r) => 'error' in r && /checkpoint/.test(r.error)));
    };
    await refused(); // No persisted root profile.
    await checkpoint(intent(a));
    await refused(); // One covered path must not authorize a partial write.
    await checkpoint({ ...pending, rootPath: userData });
    await refused();
    await checkpoint({ ...pending, locationId: 'rebound' });
    await refused();
    await checkpoint({ ...pending, proofs: undefined });
    await refused(); // Every edit needs recoverable evidence before it may start.
    await checkpoint({ ...pending, proofs: pending.proofs!.map((proof) => ({ ...proof, operationId: '0'.repeat(32) })) });
    await refused();
    await checkpoint({ ...pending, proofs: pending.proofs!.map((proof) => ({ ...proof, identity: '0'.repeat(64) })) });
    await refused();
    await checkpoint(pending, pending);
    await refused();
    assert.equal(writes.mock.calls.length, 0);
    assert.equal(await storage.persistRead(receiptKey(id)), null);
    assert.equal(await readSidecar(a.filePath), null);
    assert.equal(await readSidecar(b.filePath), null);
  });

  it('rejects both concurrent and already recorded operation IDs without replaying a write', async (t) => {
    const a = await item('A/same.txt');
    await checkpoint(intent(a));
    const writes = t.mock.method(tags, 'editCollectionTags');
    const submit = () => journal(root, [a], [], id);
    const [saved] = await Promise.all([submit(), assert.rejects(submit(), /already active/)]);
    assert.deepEqual(saved, [{ filePath: a.filePath, tags: ['done'] }]);
    await assert.rejects(submit(), /already recorded/);
    assert.equal(writes.mock.calls.length, 1);
    assert.deepEqual(await receipt(), { ...intent(), saved: 1 });
    assert.deepEqual(await readSidecar(a.filePath), { tags: ['done'] });
  });

  it('retains an interrupted directory receipt as index-only and leaves its namesake unconfirmed', async (t) => {
    const a = await item('A/same.txt');
    const b = await item('B/same.txt');
    await checkpoint(intent(a, b));
    const edit = tags.editCollectionTags;
    t.mock.method(tags, 'editCollectionTags', async (...args: Parameters<typeof edit>) => {
      const [location, [first], workflow, progress, operation] = args;
      await edit(location, [first], workflow, progress, operation);
      throw new Error('interrupted before final IPC reply');
    });
    await assert.rejects(journal(root, [a, b], [], id), /interrupted/);
    assert.deepEqual(await receipt(), {
      ...intent(b), saved: 1, indexErrors: [{ filePath: a.filePath, error: 'Index refresh pending' }],
    });
    assert.deepEqual(await readSidecar(a.filePath), { tags: ['done'] });
    assert.equal(await readSidecar(b.filePath), null);
    await assert.rejects(journal(root, [a, b], [], id), /already recorded/);
  });

  it('proves an atomic tag commit when neither progress nor final receipt was written', async (t) => {
    const a = await item('A/same.txt');
    const b = await item('B/same.txt');
    const pending = intent(a, b);
    await checkpoint(pending);
    failReceiptRename(t, 'all');
    await fs.appendFile(b.filePath, 'changed');
    const results = await journal(root, [a, b], [], id);
    assert.ok('tags' in results[0] && 'error' in results[1]);
    assert.equal(await storage.persistRead(receiptKey(id)), null);
    const target = path.join(root, 'A', '.whale', 'wsd.json');
    const bytes = await fs.readFile(target);
    const stat = await fs.stat(target, { bigint: true });
    const expected = { confirmed: [a.filePath], indexErrors: [] };
    // A second crash before profile acknowledgement must not change any outcome.
    assert.deepEqual(await tags.verifyCollectionTags(root, pending.proofs!, []), expected);
    assert.deepEqual(await tags.verifyCollectionTags(root, pending.proofs!, []), expected);
    assert.deepEqual(await fs.readFile(target), bytes);
    const after = await fs.stat(target, { bigint: true });
    assert.equal(after.ino, stat.ino);
    assert.equal(after.mtimeNs, stat.mtimeNs);
    assert.equal(await readSidecar(b.filePath), null);
  });

  it('recovers a failed progress write from the final receipt, including the rejected original identity', async (t) => {
    const a = await item('A/ok.txt');
    const b = await item('A/changed.txt');
    await checkpoint(intent(a, b));
    await fs.writeFile(b.filePath, 'different');
    const errors = failReceiptRename(t, 1);
    const [saved, refused] = await journal(root, [a, b], [], id);
    assert.deepEqual(saved, { filePath: a.filePath, tags: ['done'] });
    assert.ok('error' in refused && refused.identity === b.identity);
    const { filePath, identity, mtime, size, isDir, tags: originalTags } = b;
    assert.deepEqual(await receipt(), {
      ...intent(), saved: 1, add: ['done'],
      failures: [{ filePath, identity, mtime, size, isDir, tags: originalTags, error: refused.error }],
    });
    assert.ok(errors.mock.calls.some(({ arguments: [text] }) => String(text).includes('checkpoint failed')));
    assert.deepEqual(await readSidecar(a.filePath), { tags: ['done'] });
    assert.equal(await readSidecar(b.filePath), null);
  });

  it('returns a confirmed success if the final rename fails and preserves the prior index-only receipt', async (t) => {
    const a = await item('A/ok.txt');
    await checkpoint(intent(a));
    const errors = failReceiptRename(t, 2);
    assert.deepEqual(await journal(root, [a], [], id), [{ filePath: a.filePath, tags: ['done'] }]);
    assert.deepEqual(await receipt(), {
      ...intent(), saved: 1, indexErrors: [{ filePath: a.filePath, error: 'Index refresh pending' }],
    });
    assert.ok(errors.mock.calls.some(({ arguments: [text] }) => String(text).includes('final receipt write failed')));
    const files = await fs.readdir(path.join(userData, 'persist'));
    assert.ok(!files.some((name) => name.endsWith('.tmp') || name === receiptKey(id) + '.json.bak'));
    assert.deepEqual(await readSidecar(a.filePath), { tags: ['done'] });
  });
});
