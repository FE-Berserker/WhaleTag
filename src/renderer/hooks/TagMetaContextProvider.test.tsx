import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Provider as ReduxProvider } from 'react-redux';
import { createStore, type AnyAction, type Store } from 'redux';

import type { DirEntry, TagEdit, TagEditResult } from '../../shared/ipc-types';
import * as ipcModule from '-/services/ipc-api';
import { setTagColors } from '-/reducers/settings';
import {
  TagMetaContextProvider,
  saveManyTagSidecars,
  useTagMetaContext,
  type TagMetaSaveManyError,
} from './TagMetaContextProvider';
import * as directoryContextModule from './DirectoryContentContextProvider';
import * as locationContextModule from './CurrentLocationContextProvider';
import * as nowModule from './useNow';

const originalUseDirectoryContent = directoryContextModule.useDirectoryContentContext;
const originalUseCurrentLocation = locationContextModule.useCurrentLocationContext;
const originalSubscribeNow = nowModule.subscribeNow;
const originalGetNowSnapshot = nowModule.getNowSnapshot;
const originalIpc = ipcModule.ipcApi;
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
const applied: unknown[] = [];

let tagsByName = new Map<string, string[]>();
let currentNow = new Date(2026, 0, 2, 12);
let subscribeCalls = 0;
let unsubscribeCalls = 0;
let latest: ReturnType<typeof useTagMetaContext> | null = null;
const listeners = new Set<() => void>();
let cleanupDom: (() => void) | undefined;

function Probe() {
  latest = useTagMetaContext();
  return null;
}

function makeStore() {
  const actions: AnyAction[] = [];
  const store = createStore((state = {
    settings: { tagColors: {} }, workflow: { stages: [{ value: 'review' }] },
  }, action: AnyAction) => {
    actions.push(action);
    return state;
  });
  return { store, actions };
}

function tree(store: Store) {
  return (
    <ReduxProvider store={store}>
      <TagMetaContextProvider>
        <Probe />
      </TagMetaContextProvider>
    </ReduxProvider>
  );
}

function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}${month}${day}`;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  (directoryContextModule as { useDirectoryContentContext: unknown }).useDirectoryContentContext =
    () => ({ tagsByName, applySidecarUpdates: (batch: unknown) => applied.push(batch) });
  (locationContextModule as { useCurrentLocationContext: unknown }).useCurrentLocationContext =
    () => ({ currentDirectoryPath: '/root' });
  (nowModule as { subscribeNow: unknown }).subscribeNow = (listener: () => void) => {
    subscribeCalls += 1;
    listeners.add(listener);
    return () => {
      unsubscribeCalls += 1;
      listeners.delete(listener);
    };
  };
  (nowModule as { getNowSnapshot: unknown }).getNowSnapshot = () => currentNow;
});

afterEach(() => {
  cleanup();
  (ipcModule as { ipcApi: unknown }).ipcApi = originalIpc;
  applied.length = 0;
  tagsByName = new Map();
  currentNow = new Date(2026, 0, 2, 12);
  subscribeCalls = 0;
  unsubscribeCalls = 0;
  latest = null;
  listeners.clear();
});

after(() => {
  (directoryContextModule as { useDirectoryContentContext: unknown }).useDirectoryContentContext =
    originalUseDirectoryContent;
  (locationContextModule as { useCurrentLocationContext: unknown }).useCurrentLocationContext =
    originalUseCurrentLocation;
  (nowModule as { subscribeNow: unknown }).subscribeNow = originalSubscribeNow;
  (nowModule as { getNowSnapshot: unknown }).getNowSnapshot = originalGetNowSnapshot;
  cleanupDom?.();
});

describe('TagMetaContextProvider conditional now subscription', () => {
  it('does not subscribe for ordinary, rating, or period-only tags', () => {
    const { store, actions } = makeStore();
    tagsByName = new Map([
      ['/root/a.md', ['idea', '1star']],
      ['/root/b.md', ['20260701-20260702']],
    ]);
    render(tree(store));

    assert.equal(subscribeCalls, 0);
    assert.equal(listeners.size, 0);
    assert.deepEqual(
      Object.fromEntries(
        (latest?.allTags ?? []).map(({ tag, count }) => [tag, count])
      ),
      { idea: 1, 'smart:star1': 1, 'period:': 1 }
    );

    const colorActionType = setTagColors({}).type;
    const colorAction = actions.find((action) => action.type === colorActionType);
    assert.ok(colorAction, 'ordinary tags still receive automatic colors');
    const colors = (colorAction as AnyAction & { payload: Record<string, string> }).payload;
    assert.deepEqual(Object.keys(colors).sort(), ['idea', 'period:', 'smart:star1']);
    assert.equal(new Set(Object.values(colors)).size, 3);
  });

  it('counts repeated smart tags per file without conflating literal keys with folds', () => {
    const { store } = makeStore();
    const tags = ['idea', 'period:', '20260701-20260702', '20260703-20260704',
      'date:', 'today-20200101', 'today-20200102', 'geo:30,120', '1star'];
    tagsByName = new Map(Array.from({ length: 500 }, (_, i) => [String(i), tags]));
    render(tree(store));
    assert.deepEqual(Object.fromEntries((latest?.allTags ?? []).map(({ tag, count }) => [tag, count])),
      { idea: 500, 'period:': 1000, 'date:': 1000, 'geo:': 500, 'smart:star1': 500 });
    assert.equal(subscribeCalls, 1);
  });

  it('keeps minute ticks driving fresh-to-stale date folding', () => {
    currentNow = new Date(2026, 0, 2, 12);
    tagsByName = new Map([['/root/a.md', [`today-${dayKey(currentNow)}`]]]);
    const { store } = makeStore();
    render(tree(store));

    assert.equal(subscribeCalls, 1);
    assert.equal(listeners.size, 1);
    assert.deepEqual(latest?.allTags, [{ tag: 'smart:today', count: 1 }]);

    act(() => {
      currentNow = new Date(2026, 0, 3, 12);
      for (const listener of listeners) listener();
    });

    assert.equal(subscribeCalls, 1, 'a tick reuses the existing subscription');
    assert.deepEqual(latest?.allTags, [{ tag: 'smart:yesterday', count: 1 }]);

    act(() => {
      currentNow = new Date(2026, 0, 4, 12);
      for (const listener of listeners) listener();
    });
    assert.equal(subscribeCalls, 1);
    assert.deepEqual(latest?.allTags, [{ tag: 'date:', count: 1 }]);
  });

  it('subscribes and unsubscribes as date tags enter and leave', () => {
    tagsByName = new Map([['/root/a.md', ['idea']]]);
    const { store } = makeStore();
    const view = render(tree(store));
    assert.equal(subscribeCalls, 0);

    tagsByName = new Map([['/root/a.md', ['today-20200101']]]);
    view.rerender(tree(store));
    assert.equal(subscribeCalls, 1);
    assert.equal(listeners.size, 1);
    assert.deepEqual(latest?.allTags, [{ tag: 'date:', count: 1 }]);

    tagsByName = new Map([['/root/a.md', ['20260701-20260702']]]);
    view.rerender(tree(store));
    assert.equal(unsubscribeCalls, 1);
    assert.equal(listeners.size, 0);

    tagsByName = new Map([['/root/a.md', ['today-20200101']]]);
    view.rerender(tree(store));
    assert.equal(subscribeCalls, 2);
    assert.equal(listeners.size, 1);

    view.unmount();
    assert.equal(unsubscribeCalls, 2);
    assert.equal(listeners.size, 0);
  });
});

describe('saveManyTagSidecars', () => {
  it('queues collection edits behind directory saves and mirrors only confirmed sidecars', async () => {
    const calls: string[] = [];
    let finish!: (result: TagEditResult[]) => void;
    const first = new Promise<TagEditResult[]>((resolve) => { finish = resolve; });
    const a = file('/root/a/image.jpg');
    const b = file('/root/b/image.jpg');
    const edits = [a, b].map((entry) => ({
      filePath: entry.path, add: ['done'], remove: ['review'], mtime: 22, size: 33,
      isDir: false, tags: ['review'],
    }));
    const results = [
      { filePath: b.path, error: 'busy' },
      { filePath: a.path, tags: ['done', 'other'], indexError: 'index offline' },
    ];
    (ipcModule as { ipcApi: unknown }).ipcApi = {
      editTags: () => { calls.push('directory'); return first; },
      editCollectionTags: async (root: string, submitted: TagEdit[], workflow: string[], operation: string) => {
        assert.equal(operation, 'operation');
        calls.push('collection');
        assert.equal(root, '/root');
        assert.deepEqual(submitted, edits);
        assert.deepEqual(workflow, ['review']);
        return results;
      },
    };
    render(tree(makeStore().store));
    const write = latest!.save(a, { tags: ['review'] });
    const batch = latest!.saveCollection('/root', edits, 'operation');
    assert.deepEqual(calls, ['directory']);
    finish([{ tags: ['review'] }]);
    await write;
    assert.deepEqual(await batch, results);
    assert.deepEqual(calls, ['directory', 'collection']);
    assert.deepEqual(applied, [
      [{ path: a.path, meta: { tags: ['review'] } }],
      [{ path: a.path, meta: { tags: ['done', 'other'] } }],
    ]);
  });

  const file = (path: string): DirEntry => ({
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: '2026-01-01T00:00:00.000Z',
    extension: 'jpg',
  });
  const updates = ['/a.jpg', '/b.jpg', '/c.jpg'].map((path) => ({
    entry: file(path),
    meta: { tags: ['new'] },
  }));

  it('adds safely before metadata arrives and keeps filename tags out of the sidecar', async () => {
    const entry = file('/a[embedded].jpg');
    const visible = new Map([[entry.path, ['embedded']]]);
    await saveManyTagSidecars(
      [{ entry, meta: { tags: ['embedded', 'new'] } }],
      visible,
      async (edits) => {
        assert.deepEqual(edits, [{ filePath: entry.path, add: ['new'], remove: [] }]);
        return [{ tags: ['unseen', 'new'] }];
      },
      (saved) => assert.deepEqual(saved, [{ entry, meta: { tags: ['unseen', 'new'] } }])
    );
  });

  it('queues overlapping edits, merges the actual reply, and keeps description writes separate', async () => {
    const calls: TagEdit[][] = [];
    const writes: unknown[] = [];
    let resolveFirst!: (results: TagEditResult[]) => void;
    const firstReply = new Promise<TagEditResult[]>((resolve) => { resolveFirst = resolve; });
    (ipcModule as { ipcApi: unknown }).ipcApi = {
      editTags: async (edits: TagEdit[], workflow: string[]) => {
        calls.push(edits);
        assert.deepEqual(workflow, ['review']);
        if (calls.length === 1) return firstReply;
        return [{ tags: ['external', 'one', 'two'] }];
      },
      writeSidecar: async (...args: unknown[]) => { writes.push(args); },
    };
    const entry = file('/a.jpg');
    tagsByName.set(entry.path, ['old']);
    render(tree(makeStore().store));
    const first = latest!.save(entry, { tags: ['old', 'one'], description: 'stale' });
    const second = latest!.saveMany([{ entry, meta: { tags: ['two'] } }]);
    await latest!.save(entry, { description: 'fresh' });
    assert.deepEqual(writes, [[entry.path, { description: 'fresh' }]]);
    assert.deepEqual(calls, [[{ filePath: entry.path, add: ['one'], remove: [] }]]);
    resolveFirst([{ tags: ['old', 'external', 'one'] }]);
    await Promise.all([first, second]);
    assert.deepEqual(calls[1], [{ filePath: entry.path, add: ['two'], remove: ['old'] }]);
    assert.deepEqual(applied, [
      [{ path: entry.path, meta: { description: 'fresh' } }],
      [{ path: entry.path, meta: { tags: ['old', 'external', 'one'] } }],
      [{ path: entry.path, meta: { tags: ['external', 'one', 'two'] } }],
    ]);
  });

  it('allows unrelated files to proceed and releases queued edits even on failure', async () => {
    const paths: string[] = [];
    (ipcModule as { ipcApi: unknown }).ipcApi = {
      editTags: async ([edit]: TagEdit[]) => {
        paths.push(edit.filePath);
        if (paths.length === 1) return [{ error: 'disk full' }];
        return [{ tags: edit.add }];
      },
    };
    render(tree(makeStore().store));
    const failed = latest!.save(file('/a.jpg'), { tags: ['one'] });
    const next = latest!.save(file('/a.jpg'), { tags: ['two'] });
    const other = latest!.save(file('/b.jpg'), { tags: ['three'] });
    await Promise.all([assert.rejects(failed, /disk full/), next, other]);
    assert.deepEqual(paths, ['/a.jpg', '/b.jpg', '/a.jpg']);
    assert.equal(applied.length, 2);
  });

  it('patches only successful paths once and rejects with every write error', async () => {
    const attempted: string[] = [];
    const appliedPaths: string[] = [];
    await assert.rejects(
      saveManyTagSidecars(
        updates,
        new Map(),
        async (edits) => {
          attempted.push(...edits.map((edit) => edit.filePath));
          return [{ tags: ['new'] }, { error: 'sidecar read-only' }, { error: 'disk full' }];
        },
        (successful) => {
          appliedPaths.push(...successful.map((update) => update.entry.path));
        }
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        const failure = error as TagMetaSaveManyError;
        assert.equal(failure.updatedCount, 1);
        assert.deepEqual(failure.errors, [
          'b.jpg: sidecar read-only',
          'c.jpg: disk full',
        ]);
        assert.equal(
          failure.message,
          'b.jpg: sidecar read-only; c.jpg: disk full'
        );
        return true;
      }
    );
    assert.deepEqual(attempted, ['/a.jpg', '/b.jpg', '/c.jpg']);
    assert.deepEqual(appliedPaths, ['/a.jpg'], 'failed writes are not patched');
  });

  it('bounds the error message while retaining every failure detail', async () => {
    const manyUpdates = ['/a.jpg', '/b.jpg', '/c.jpg', '/d.jpg'].map((path) => ({
      entry: file(path),
      meta: { tags: ['new'] },
    }));
    await assert.rejects(
      saveManyTagSidecars(
        manyUpdates,
        new Map(),
        async (edits) => edits.map(({ filePath }) => ({ error: `failed ${filePath}` })),
        async () => undefined
      ),
      (error: unknown) => {
        const failure = error as TagMetaSaveManyError;
        assert.equal(failure.updatedCount, 0);
        assert.equal(failure.errors.length, 4);
        assert.equal(
          failure.message,
          'a.jpg: failed /a.jpg; b.jpg: failed /b.jpg; c.jpg: failed /c.jpg; …'
        );
        return true;
      }
    );
  });

  it('reports an IPC failure for all unconfirmed paths without patching the view', async () => {
    await assert.rejects(
      saveManyTagSidecars(
        updates,
        new Map(),
        async () => { throw new Error('IPC failed'); },
        () => assert.fail('must not patch without results')
      ),
      (error: unknown) => {
        const failure = error as TagMetaSaveManyError;
        assert.equal(failure.updatedCount, 0);
        assert.deepEqual(failure.errors, updates.map(({ entry }) => `${entry.name}: IPC failed`));
        return true;
      }
    );
  });

  it('keeps the successful saveMany contract and patches once', async () => {
    const batches: TagEdit[][] = [];
    const appliedPaths: string[] = [];
    const result = await saveManyTagSidecars(
      updates,
      new Map([['/b.jpg', ['remove']]]),
      async (edits) => {
        batches.push(edits);
        return edits.map((edit) => ({ tags: edit.add }));
      },
      (successful) => {
        appliedPaths.push(...successful.map((update) => update.entry.path));
      }
    );

    assert.equal(result, undefined);
    assert.deepEqual(batches, [[
      { filePath: '/a.jpg', add: ['new'], remove: [] },
      { filePath: '/b.jpg', add: ['new'], remove: ['remove'] },
      { filePath: '/c.jpg', add: ['new'], remove: [] },
    ]]);
    assert.deepEqual(appliedPaths, ['/a.jpg', '/b.jpg', '/c.jpg']);
  });
});
