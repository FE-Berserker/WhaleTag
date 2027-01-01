import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import storage, { setPersistFailureHandler } from './storage';
import type { CollectionRecovery } from '../../shared/collection-receipts';

interface FakeWhale {
  persistRead: (key: string) => Promise<unknown>;
  persistWrite: (key: string, value: string) => Promise<void>;
  persistDelete: (key: string) => Promise<void>;
}

const globalScope = globalThis as unknown as {
  window?: { whale: FakeWhale };
  localStorage?: {
    getItem: (key: string) => string | null;
    removeItem: (key: string) => void;
  };
};

let failures: { kind: string; error: unknown }[] = [];

function installWhale(whale: FakeWhale): void {
  globalScope.window = { whale };
}

function noopWhale(overrides: Partial<FakeWhale> = {}): FakeWhale {
  return {
    persistRead: async () => '{"ok":true}',
    persistWrite: async () => {},
    persistDelete: async () => {},
    ...overrides,
  };
}

beforeEach(() => {
  failures = [];
  setPersistFailureHandler((kind, error) => {
    failures.push({ kind, error });
  });
});

afterEach(() => {
  delete globalScope.window;
  delete globalScope.localStorage;
  setPersistFailureHandler(null);
});

describe('interrupted collection operations', () => {
  const key = 'persist:whale-root';
  const a = '/photos/a/same.jpg';
  const b = '/photos/b/same.jpg';
  const intent: CollectionRecovery = {
    version: 1, operationId: 'a'.repeat(32), collectionId: 'c1', locationId: 'photos', rootPath: '/photos',
    add: [], remove: [], failures: [], indexErrors: [], uncertain: [a, b], saved: 0,
  };
  const receiptKey = 'collection-' + intent.operationId;
  const failure = {
    filePath: b, tags: ['pending'], identity: '1'.repeat(64), size: 23, isDir: false, mtime: 100, error: 'lock',
  };
  const complete = { ...intent, saved: 1, add: ['done'], remove: ['pending'], uncertain: [], failures: [failure] };
  function root(records: CollectionRecovery[]) {
    return JSON.stringify({ savedsearches: JSON.stringify({ items: [], collectionRecovery: records }), settings: '{}' });
  }
  function fixture(receipt: unknown, initial = intent) {
    const files = new Map([[key, root([initial])]]);
    if (receipt !== null) files.set(receiptKey, JSON.stringify(receipt));
    installWhale(noopWhale({
      persistRead: async (name) => files.get(name) ?? null,
      persistWrite: async (name, value) => { files.set(name, value); },
      persistDelete: async (name) => { files.delete(name); },
    }));
    return files;
  }
  async function restored(): Promise<CollectionRecovery[]> {
    const value = await storage.getItem(key);
    return JSON.parse(JSON.parse(value).savedsearches).collectionRecovery;
  }

  it('survives repeated crashes before acknowledging an interrupted partial commit', async () => {
    const partial = { ...intent, saved: 1, indexErrors: [{ filePath: a, error: 'pending' }], uncertain: [b] };
    const files = fixture(partial);
    const expected = { ...partial };
    delete expected.operationId;
    assert.deepEqual(await restored(), [expected]);
    assert.deepEqual(await restored(), [expected]);
    assert.ok(files.has(receiptKey));
    await storage.setItem(key, root([expected]));
    assert.ok(!files.has(receiptKey));
    assert.deepEqual(await restored(), [expected]);
  });

  it('retains original identities without a journal, and never substitutes a receipt-supplied identity', async () => {
    const proofs = [a, b].map((filePath, i) => ({
      filePath, identity: String(i).repeat(64), operationId: intent.operationId!,
    }));
    const original = { ...intent, proofs };
    const files = fixture(null, original);
    const [before] = await restored();
    assert.equal(before.operationId, undefined);
    assert.deepEqual(before.proofs, proofs);
    assert.deepEqual(before.failures, []);
    files.set(receiptKey, JSON.stringify({
      ...original, saved: 1, uncertain: [b], indexErrors: [{ filePath: a, error: 'pending' }],
      proofs: [{ ...proofs[1], identity: 'e'.repeat(64) }],
    }));
    const [partial] = await restored();
    assert.deepEqual(partial.proofs, [proofs[1]]);
    await storage.setItem(key, root([partial]));
    assert.deepEqual(await restored(), [partial]);
    assert.ok(!files.has(receiptKey));
  });

  it('keeps a legacy manual review separate from a retry in the same checkpoint', async () => {
    const proof = { filePath: b, identity: failure.identity, operationId: intent.operationId! };
    const mixed = { ...intent, proofs: [proof] };
    for (const invalid of [
      complete,
      { ...complete, saved: 0, uncertain: [a], failures: [{ ...failure, identity: '2'.repeat(64) }] },
      { ...complete, saved: 0, uncertain: [b], failures: [{ ...failure, filePath: a }] },
      { ...intent, saved: 1, uncertain: [b], indexErrors: [{ filePath: a, error: 'stale' }] },
    ]) {
      fixture(invalid, mixed);
      const [pending] = await restored();
      assert.deepEqual(pending.uncertain, [a, b]);
      assert.deepEqual(pending.failures, []);
      assert.deepEqual(pending.proofs, [proof]);
      assert.equal(pending.saved, 0);
    }
    fixture({ ...complete, saved: 0, uncertain: [a] }, mixed);
    const [valid] = await restored();
    assert.deepEqual(valid.uncertain, [a]);
    assert.deepEqual(valid.failures, [failure]);
    assert.equal(valid.proofs, undefined);
  });

  it('restores only explicit failures, and removes fully acknowledged operations', async () => {
    const files = fixture(complete);
    const [result] = await restored();
    assert.deepEqual(result.failures, [failure]);
    assert.deepEqual(result.add, ['done']);
    assert.equal(result.saved, 1);
    assert.equal(result.operationId, undefined);
    files.set(receiptKey, JSON.stringify({ ...intent, saved: 2, uncertain: [] }));
    assert.deepEqual(await restored(), []);
    await storage.setItem(key, root([]));
    assert.ok(!files.has(receiptKey));
  });

  it('never invents a retry after a missing, corrupt, foreign or mismatched receipt', async () => {
    for (const broken of [
      null, {}, { ...complete, operationId: '0'.repeat(32) }, { ...complete, saved: 2 },
      { ...complete, rootPath: '/elsewhere' }, { ...complete, locationId: 'other' },
      { ...complete, failures: [{ ...failure, filePath: '/photos/other.jpg' }] },
      { ...complete, failures: [{ ...failure, identity: undefined }] },
    ]) {
      fixture(broken);
      const [pending] = await restored();
      assert.deepEqual(pending.failures, []);
      assert.deepEqual(pending.uncertain, [a, b]);
      assert.equal(pending.operationId, undefined);
    }
  });

  it('keeps the receipt until the replacement profile reaches disk, even on a rejected write', async () => {
    const files = fixture(complete);
    const result = await restored();
    globalScope.window!.whale.persistWrite = async () => { throw new Error('disk full'); };
    await assert.rejects(storage.setItem(key, root(result)), /disk full/);
    assert.ok(files.has(receiptKey));
    assert.deepEqual(await restored(), result);
    globalScope.window!.whale.persistWrite = async (name, value) => { files.set(name, value); };
    await storage.setItem(key, root(result));
    assert.ok(!files.has(receiptKey));
  });
});

describe('renderer persist storage adapter', () => {
  it('rejects an existing empty profile instead of returning first-run state', async () => {
    installWhale(noopWhale({ persistRead: async () => '' }));
    await assert.rejects(storage.getItem('persist:whale-root'), /empty/i);
    assert.equal(failures[0]?.kind, 'read');
  });

  it('rejects valid JSON with an unusable profile structure', async () => {
    for (const blob of ['[]', 'false', '{}', '{"settings":"null"}', '{"locations":"[]"}',
      JSON.stringify({ locations: JSON.stringify({ items: 'damaged' }), settings: '{}' })]) {
      installWhale(noopWhale({ persistRead: async () => blob }));
      await assert.rejects(storage.getItem('persist:whale-root'), /profile/i, blob);
      assert.equal(failures.at(-1)?.kind, 'read');
    }
  });

  it('migrates a partial legacy root with valid settings and a retired slice', async () => {
    const original = JSON.stringify({ settings: '{"language":"ja"}', ai: '{}' });
    const changes: string[] = [];
    installWhale(noopWhale({
      persistRead: async () => null,
      persistWrite: async (_key, value) => { changes.push(value); },
    }));
    globalScope.localStorage = {
      getItem: () => original,
      removeItem: (key) => { changes.push(key); },
    };
    assert.equal(await storage.getItem('persist:whale-root'), original);
    assert.deepEqual(changes, [original, 'persist:whale-root']);
    assert.deepEqual(failures, []);
  });

  it('keeps an unreadable legacy profile in place without publishing it', async () => {
    const changes: string[] = [];
    installWhale(noopWhale({
      persistRead: async () => null,
      persistWrite: async () => { changes.push('write'); },
    }));
    globalScope.localStorage = {
      getItem: () => '{"locations":"{"}',
      removeItem: () => { changes.push('delete'); },
    };
    await assert.rejects(storage.getItem('persist:whale-root'));
    assert.deepEqual(changes, []);
    assert.equal(failures[0]?.kind, 'read');
  });

  it('includes earlier pending writes in the last save promise', async () => {
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => { resume = resolve; });
    const writes: string[] = [];
    installWhale(noopWhale({ persistWrite: async (_key, value) => {
      if (value === 'A') await pending;
      writes.push(value);
    } }));
    const first = storage.setItem('k', 'A');
    const last = storage.setItem('k', 'B');
    await Promise.resolve();
    resume();
    await last;
    assert.deepEqual(writes, ['A', 'B']);
    await first;
  });

  it('reads a string blob without reporting a failure', async () => {
    installWhale(noopWhale());
    assert.equal(await storage.getItem('whale-root'), '{"ok":true}');
    assert.deepEqual(failures, []);
  });

  it('rejects and reports a read IPC failure instead of returning null', async () => {
    const error = new Error('disk gone');
    installWhale(
      noopWhale({
        persistRead: async () => {
          throw error;
        },
      })
    );

    await assert.rejects(storage.getItem('whale-root'), /disk gone/);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].kind, 'read');
    assert.equal(failures[0].error, error);
  });

  it('rejects a non-string read result instead of feeding it to JSON.parse', async () => {
    installWhale(noopWhale({ persistRead: async () => 42 }));

    await assert.rejects(storage.getItem('whale-root'), /non-string/);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].kind, 'read');
  });

  it('reports write and delete failures and rethrows them', async () => {
    installWhale(
      noopWhale({
        persistWrite: async () => {
          throw new Error('readonly');
        },
        persistDelete: async () => {
          throw new Error('locked');
        },
      })
    );

    await assert.rejects(storage.setItem('k', 'v'), /readonly/);
    await assert.rejects(storage.removeItem('k'), /locked/);
    assert.deepEqual(
      failures.map((failure) => failure.kind),
      ['write', 'delete']
    );
  });

  it('keeps the legacy localStorage blob when migrating it fails', async () => {
    const removed: string[] = [];
    installWhale(
      noopWhale({
        persistRead: async () => null,
        persistWrite: async () => {
          throw new Error('no space');
        },
      })
    );
    globalScope.localStorage = {
      getItem: () => '{"legacy":1}',
      removeItem: (key) => {
        removed.push(key);
      },
    };

    // The legacy blob is still the user's real state: a failed migration must
    // not turn into a null (which redux-persist would treat as first run), and
    // the blob stays so the next read can retry the copy.
    assert.equal(await storage.getItem('whale-root'), '{"legacy":1}');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].kind, 'write');
    assert.deepEqual(removed, []);
  });

  it('drops the legacy localStorage blob once the migrated copy is on disk', async () => {
    const removed: string[] = [];
    const written: { key: string; value: string }[] = [];
    installWhale(
      noopWhale({
        persistRead: async () => null,
        persistWrite: async (key, value) => {
          written.push({ key, value });
        },
      })
    );
    globalScope.localStorage = {
      getItem: () => '{"legacy":1}',
      removeItem: (key) => {
        removed.push(key);
      },
    };

    assert.equal(await storage.getItem('whale-root'), '{"legacy":1}');
    assert.deepEqual(written, [{ key: 'whale-root', value: '{"legacy":1}' }]);
    // Otherwise a settings file that later goes missing would make this
    // "one-time" migration run again and resurrect the years-old settings.
    assert.deepEqual(removed, ['whale-root']);
    assert.deepEqual(failures, []);
  });

  it('a localStorage that cannot drop the blob does not fail the read or report a persist failure', async () => {
    installWhale(noopWhale({ persistRead: async () => null }));
    globalScope.localStorage = {
      getItem: () => '{"legacy":1}',
      removeItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    assert.equal(await storage.getItem('whale-root'), '{"legacy":1}');
    assert.deepEqual(failures, []);
  });

  it('a localStorage that cannot be read is treated as no legacy blob (first run)', async () => {
    installWhale(noopWhale({ persistRead: async () => null }));
    globalScope.localStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      removeItem: () => {},
    };

    assert.equal(await storage.getItem('whale-root'), null);
    assert.deepEqual(failures, []);
  });

  it('throws without reportFailure when window.whale is unavailable', async () => {
    await assert.rejects(storage.getItem('whale-root'), /window\.whale/);
    assert.deepEqual(failures, []);
  });
});
