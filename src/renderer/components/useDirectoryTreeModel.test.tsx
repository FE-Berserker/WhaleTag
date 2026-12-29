import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { ReactNode } from 'react';
import type { DirEntry } from '../../shared/ipc-types';
import type { DirectoryTreeModelOptions } from './useDirectoryTreeModel';

type Rtl = typeof import('@testing-library/react');
type DirChangedEvent = { rootPath: string; paths: string[] };

const require_ = createRequire(__filename);
const savedCache = new Map<string, NodeJS.Module | undefined>();
let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let useDirectoryTreeModel!: typeof import('./useDirectoryTreeModel').useDirectoryTreeModel;
let directoryTreeReducer!: typeof import('./useDirectoryTreeModel').directoryTreeReducer;
let orphanedLoadErrors!: typeof import('./useDirectoryTreeModel').orphanedLoadErrors;
type DirectoryTreeState = import('./useDirectoryTreeModel').DirectoryTreeState;
let RefreshProvider!: typeof import('../hooks/DirectoryTreeRefreshContextProvider').DirectoryTreeRefreshContextProvider;
let useDirectoryTreeRefresh!: typeof import('../hooks/DirectoryTreeRefreshContextProvider').useDirectoryTreeRefresh;
type DirectoryTreeRefreshContextValue = ReturnType<
  typeof import('../hooks/DirectoryTreeRefreshContextProvider').useDirectoryTreeRefresh
>;
/** The provider's `refreshTree` bridge, captured from inside the wrapper. */
let refreshApi: DirectoryTreeRefreshContextValue | undefined;

// An in-memory folder tree. Keys are spelled the way the main process spells
// entry paths on Windows (native separators), which is what the tree caches.
const ROOT = 'C:\\root';
const A = `${ROOT}\\a`;
const X = `${A}\\x`;
const B = `${ROOT}\\b`;
let folders: Map<string, DirEntry[]>;
/** Every `listDirectory` call, in order. */
let calls: string[] = [];
/** When set, `listDirectory` delegates here (deferred / failing reads). */
let listDirectoryImpl: ((dirPath: string) => Promise<DirEntry[]>) | null = null;
let dirChangedListeners: Array<(ev: DirChangedEvent) => void> = [];

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!savedCache.has(modulePath)) savedCache.set(modulePath, require_.cache[modulePath]);
  const existing = require_.cache[modulePath];
  require_.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
}

function stamp(): string {
  return '2026-01-01T00:00:00.000Z';
}

function dir(parent: string, name: string): DirEntry {
  return {
    name,
    path: `${parent}\\${name}`,
    isDirectory: true,
    isFile: false,
    size: 0,
    modified: stamp(),
    extension: '',
  };
}

function file(parent: string, name: string): DirEntry {
  return {
    name,
    path: `${parent}\\${name}`,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: stamp(),
    extension: 'txt',
  };
}

function seedFolders(): void {
  folders = new Map([
    [ROOT, [dir(ROOT, 'a'), dir(ROOT, 'b'), file(ROOT, 'r.txt')]],
    [A, [dir(A, 'x'), file(A, 'a.txt')]],
    [X, [file(X, 'x.txt')]],
  ]);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetFixtures(): void {
  seedFolders();
  calls = [];
  listDirectoryImpl = null;
  dirChangedListeners = [];
}

before(() => {
  // jsdom first, react-dom after (see AGENTS.md: a static import would load
  // react-dom before the DOM exists and pick its legacy event branch).
  cleanupDom = globalJsdom();
  injectMock('-/services/ipc-api', {
    ipcApi: {
      directorySnapshot: async (dirPath: string, options: unknown) => {
        assert.deepEqual(options, { tree: true });
        calls.push(dirPath);
        return JSON.stringify(listDirectoryImpl
          ? await listDirectoryImpl(dirPath)
          : folders.get(dirPath) ?? []);
      },
      onDirChanged: (cb: (ev: DirChangedEvent) => void) => {
        dirChangedListeners.push(cb);
        return () => {
          dirChangedListeners = dirChangedListeners.filter((l) => l !== cb);
        };
      },
    },
  });
  injectMock('-/services/allowed-roots', {
    waitForAllowedRoots: async () => undefined,
  });
  const refresh = require_('../hooks/DirectoryTreeRefreshContextProvider') as typeof import('../hooks/DirectoryTreeRefreshContextProvider');
  RefreshProvider = refresh.DirectoryTreeRefreshContextProvider;
  useDirectoryTreeRefresh = refresh.useDirectoryTreeRefresh;
  const model = require_('./useDirectoryTreeModel') as typeof import('./useDirectoryTreeModel');
  useDirectoryTreeModel = model.useDirectoryTreeModel;
  directoryTreeReducer = model.directoryTreeReducer;
  orphanedLoadErrors = model.orphanedLoadErrors;
  // Real fs.watch events are coalesced over 300 ms in production; waiting that
  // out in every burst test buys nothing, so shrink only the quiet period.
  model._setTreeWatchDebounceForTest(30);
  return import('@testing-library/react').then((mod) => {
    rtl = mod;
    resetFixtures();
  });
});

afterEach(() => {
  rtl.cleanup();
  refreshApi = undefined;
  resetFixtures();
});

after(() => {
  cleanupDom?.();
  for (const [modulePath, original] of savedCache) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  delete require_.cache[require_.resolve('./useDirectoryTreeModel')];
});

function Capture() {
  refreshApi = useDirectoryTreeRefresh();
  return null;
}

/** The REAL refresh provider around the hook: the registration path is under test too. */
function Wrapper({ children }: { children?: ReactNode }) {
  return (
    <RefreshProvider>
      <Capture />
      {children}
    </RefreshProvider>
  );
}

function mount(props: DirectoryTreeModelOptions) {
  return rtl.renderHook(
    (p: DirectoryTreeModelOptions) => useDirectoryTreeModel(p),
    { initialProps: props, wrapper: Wrapper }
  );
}

const atRoot = (): DirectoryTreeModelOptions => ({
  locationId: 'L1',
  rootPath: ROOT,
  currentDirectoryPath: ROOT,
});

/** How many times `dirPath` has been listed so far. */
function listed(dirPath: string): number {
  return calls.filter((p) => p === dirPath).length;
}

function names(entries: DirEntry[] | undefined): string[] {
  return (entries ?? []).map((e) => e.name);
}

function emit(ev: DirChangedEvent): void {
  rtl.act(() => {
    for (const listener of [...dirChangedListeners]) listener(ev);
  });
}

/** Let real timers run past the watcher debounce. */
const settle = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One macrotask tick inside act: every pending read has left, and every
 * response that was already resolved has been applied. Without it a sync
 * `act()` returns before the `await`s in `load` have even issued the IPC.
 */
const flush = (): Promise<void> =>
  rtl.act(async () => {
    await settle(0);
  }) as unknown as Promise<void>;

describe('useDirectoryTreeModel', () => {
  it('waits for the primary listing or visible tab, and keeps its expansion state', async () => {
    const { result, rerender } = mount({ ...atRoot(), paused: true });
    await flush();
    assert.deepEqual(calls, []);
    rerender(atRoot());
    await rtl.waitFor(() => assert.ok(result.current.childrenByPath.has(ROOT)));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.ok(result.current.childrenByPath.has(A)));
    rerender({ ...atRoot(), paused: true });
    calls = [];
    rtl.act(() => refreshApi?.refreshTree());
    await flush();
    assert.deepEqual(calls, []);
    rerender(atRoot());
    await rtl.waitFor(() => assert.deepEqual([...calls].sort(), [ROOT, A]));
    assert.ok(result.current.expanded.has(A));
  });

  it('defers collapsed branches including their expanded descendants until revealed', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.ok(result.current.childrenByPath.has(ROOT)));
    for (const dirPath of [A, X]) {
      rtl.act(() => result.current.toggle(dirPath));
      await rtl.waitFor(() => assert.ok(result.current.childrenByPath.has(dirPath)));
    }
    rtl.act(() => result.current.toggle(A));
    folders.set(X, [file(X, 'fresh.txt')]);
    calls = [];
    rtl.act(() => refreshApi?.refreshTree());
    await rtl.waitFor(() => assert.equal(listed(ROOT), 1));
    assert.deepEqual(calls, [ROOT]);
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() =>
      assert.deepEqual(names(result.current.childrenByPath.get(X)), ['fresh.txt'])
    );
    assert.equal(listed(A), 1);
    assert.equal(listed(X), 1);
  });

  it('lists the root once on mount and a folder only when it is first expanded', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    // The reset effect and the reveal effect both ask for the root: one read.
    assert.deepEqual(calls, [ROOT]);
    assert.deepEqual([...result.current.expanded], [ROOT]);
    assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a', 'b', 'r.txt']);

    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));
    assert.equal(result.current.expanded.has(A), true);

    rtl.act(() => result.current.toggle(A));
    assert.equal(result.current.expanded.has(A), false);
    // Re-expanding serves the cached listing; `b` was never touched.
    rtl.act(() => result.current.toggle(A));
    assert.equal(listed(A), 1);
    assert.equal(listed(B), 0);
  });

  it('discards a stale listing that lands after a newer re-read of the same folder', async () => {
    const first = deferred<DirEntry[]>();
    const second = deferred<DirEntry[]>();
    let reads = 0;
    listDirectoryImpl = (dirPath) => {
      if (dirPath !== A) return Promise.resolve([...(folders.get(dirPath) ?? [])]);
      reads += 1;
      return reads === 1 ? first.promise : second.promise;
    };
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    assert.equal(result.current.loading.has(A), true);
    await flush();
    assert.equal(listed(A), 1, 'the first read is on the wire');

    // Something under `a` changes before that listing comes back.
    rtl.act(() => result.current.reloadChildren(A));
    await flush();
    assert.equal(listed(A), 2, 'a re-read is issued, not deduplicated away');

    await rtl.act(async () => {
      second.resolve([file(A, 'fresh.txt')]);
    });
    await flush();
    assert.deepEqual(names(result.current.childrenByPath.get(A)), ['fresh.txt']);
    assert.equal(result.current.loading.has(A), false);

    // The pre-change read is the LAST to arrive — it must not win.
    await rtl.act(async () => {
      first.resolve([file(A, 'stale.txt')]);
    });
    await flush();
    assert.deepEqual(names(result.current.childrenByPath.get(A)), ['fresh.txt']);
  });

  it('re-reads a folder under its cached spelling, whatever separators the caller used', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));

    rtl.act(() => result.current.reloadChildren('C:/root/a'));
    await rtl.waitFor(() => assert.equal(listed(A), 2));
    assert.equal(calls.includes('C:/root/a'), false, 'no second key for the same folder');

    // Unknown folders are skipped: they load lazily when expanded.
    const never = `${ROOT}\\never`;
    rtl.act(() => result.current.reloadChildren(never));
    assert.equal(listed(never), 0);
  });

  it('re-reads only the loaded parents of watcher changes, once per burst', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));
    calls = [];

    // Another location's watcher is not ours.
    emit({ rootPath: 'D:\\elsewhere', paths: ['x.txt'] });
    // A burst under two loaded folders. The watcher reports paths RELATIVE to
    // its root with forward slashes, while the tree caches OS-native keys:
    // `C:\root` + `a/new.txt` used to match nothing, so nothing was re-read.
    for (let i = 0; i < 3; i += 1) {
      emit({ rootPath: ROOT, paths: ['a/new.txt'] });
    }
    emit({ rootPath: ROOT, paths: ['a/x/deep.txt', 'r.txt']});

    await rtl.waitFor(() => {
      assert.equal(listed(ROOT), 1);
      assert.equal(listed(A), 1);
    });
    // `a\x` is not loaded and `b` is untouched: nothing to re-read there.
    assert.equal(listed(X), 0);
    assert.equal(listed(B), 0);
    await settle(80);
    assert.deepEqual([...calls].sort(), [ROOT, A], 'the whole burst cost one read each');
  });

  it('re-reads every loaded folder on a watcher overflow or a name-less flush', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));

    // `''` = the kernel dropped the event's name: "anything under the root".
    calls = [];
    emit({ rootPath: ROOT, paths: [''] });
    await rtl.waitFor(() => {
      assert.equal(listed(ROOT), 1);
      assert.equal(listed(A), 1);
    });

    // `[]` = the watcher's own buffer overflowed.
    calls = [];
    emit({ rootPath: ROOT, paths: [] });
    await rtl.waitFor(() => {
      assert.equal(listed(ROOT), 1);
      assert.equal(listed(A), 1);
    });
  });

  it('refreshTree(path) re-reads one folder; refreshTree() re-reads visible branches', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));

    calls = [];
    rtl.act(() => refreshApi?.refreshTree(A));
    await rtl.waitFor(() => assert.equal(listed(A), 1));
    assert.equal(listed(ROOT), 0, 'a targeted refresh leaves the other folders alone');

    calls = [];
    rtl.act(() => refreshApi?.refreshTree());
    await rtl.waitFor(() => {
      assert.equal(listed(ROOT), 1);
      assert.equal(listed(A), 1);
    });
    assert.equal(listed(B), 0, 'folders the tree never loaded stay unloaded');
    // A folder that only ERRORED is retried by the blanket refresh.
    listDirectoryImpl = (dirPath) =>
      dirPath === B
        ? Promise.reject(new Error('EBUSY'))
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    rtl.act(() => result.current.toggle(B));
    await rtl.waitFor(() => assert.equal(result.current.childrenError.get(B), 'EBUSY'));
    listDirectoryImpl = null;
    calls = [];
    rtl.act(() => refreshApi?.refreshTree());
    await rtl.waitFor(() => assert.equal(listed(B), 1));
    await rtl.waitFor(() => assert.equal(result.current.childrenError.has(B), false));
  });

  it('reveals the current folder even when the parent listing predates it', async () => {
    folders = new Map([
      [ROOT, [dir(ROOT, 'a')]],
      [A, []],
    ]);
    const { result, rerender } = mount(atRoot());
    await rtl.waitFor(() => assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a']));

    // `b` is created after the tree cached the root listing.
    folders.set(ROOT, [dir(ROOT, 'a'), dir(ROOT, 'b')]);
    folders.set(B, [file(B, 'b.txt')]);
    rerender({ locationId: 'L1', rootPath: ROOT, currentDirectoryPath: B });

    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(B)?.length, 1));
    assert.equal(result.current.expanded.has(B), true);
    assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a', 'b']);
    // Mount + exactly ONE re-validation of the stale parent.
    assert.equal(listed(ROOT), 2);
    assert.equal(listed(B), 1);
  });

  it('does not loop on a parent that really lacks the target folder', async () => {
    const { result, rerender } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    // The folder was deleted while the list still shows it (race on delete).
    folders.set(ROOT, [dir(ROOT, 'b'), file(ROOT, 'r.txt')]);
    const ghost = `${ROOT}\\gone`;
    folders.set(ghost, []);
    rerender({ locationId: 'L1', rootPath: ROOT, currentDirectoryPath: ghost });
    await rtl.waitFor(() => assert.equal(listed(ROOT), 2));
    await settle(100);
    assert.equal(listed(ROOT), 2, 'the parent is re-read once per navigation target');
    // The target itself is on the reveal chain, so it is listed — but there
    // is no row for it while the parent does not list it.
    assert.equal(listed(ghost), 1);
    assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['b', 'r.txt']);
  });

  it('does not re-validate a parent whose re-read is already on its way', async () => {
    folders = new Map([
      [ROOT, [dir(ROOT, 'a')]],
      [A, []],
    ]);
    const { result, rerender } = mount(atRoot());
    await rtl.waitFor(() => assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a']));

    // `b` appears, and something — an action, the watcher — already asked
    // for a fresh root listing. It is still in flight when the list moves
    // into `b`.
    folders.set(ROOT, [dir(ROOT, 'a'), dir(ROOT, 'b')]);
    folders.set(B, [file(B, 'b.txt')]);
    const pending = deferred<DirEntry[]>();
    listDirectoryImpl = (dirPath) =>
      dirPath === ROOT
        ? pending.promise
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    rtl.act(() => result.current.reloadChildren(ROOT));
    await flush();
    assert.equal(result.current.loading.has(ROOT), true);

    rerender({ locationId: 'L1', rootPath: ROOT, currentDirectoryPath: B });
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(B)?.length, 1));
    assert.equal(listed(ROOT), 2, 'mount + the one re-read already in flight, no third');

    // That listing was taken after `b` appeared: it settles the question.
    await rtl.act(async () => {
      pending.resolve([...(folders.get(ROOT) ?? [])]);
    });
    await rtl.waitFor(() =>
      assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a', 'b'])
    );
    assert.equal(listed(ROOT), 2);
    assert.equal(result.current.expanded.has(B), true);
  });

  it('re-validates a parent once its in-flight listing turns out to predate the target', async () => {
    folders = new Map([
      [ROOT, [dir(ROOT, 'a')]],
      [A, []],
    ]);
    const { result, rerender } = mount(atRoot());
    await rtl.waitFor(() => assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a']));

    folders.set(ROOT, [dir(ROOT, 'a'), dir(ROOT, 'b')]);
    folders.set(B, [file(B, 'b.txt')]);
    const pending = deferred<DirEntry[]>();
    let firstRead = true;
    listDirectoryImpl = (dirPath) => {
      if (dirPath !== ROOT) return Promise.resolve([...(folders.get(dirPath) ?? [])]);
      if (firstRead) {
        firstRead = false;
        return pending.promise;
      }
      return Promise.resolve([...(folders.get(ROOT) ?? [])]);
    };
    rtl.act(() => result.current.reloadChildren(ROOT));
    await flush();

    rerender({ locationId: 'L1', rootPath: ROOT, currentDirectoryPath: B });
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(B)?.length, 1));
    assert.equal(listed(ROOT), 2, 'the in-flight re-read is not duplicated');

    // The in-flight listing predates `b`: once it lands, the parent gets
    // its one re-validation after all.
    await rtl.act(async () => {
      pending.resolve([dir(ROOT, 'a')]);
    });
    await rtl.waitFor(() =>
      assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a', 'b'])
    );
    await settle(100);
    assert.equal(listed(ROOT), 3, 'exactly one re-read on top of the two');
  });

  it('does not keep retrying a failed folder that nothing lists any more', async () => {
    const { result, rerender } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    // The list still shows `gone` — deleted after the fact — so the tree
    // lists it for the reveal chain, and that read fails.
    const ghost = `${ROOT}\\gone`;
    listDirectoryImpl = (dirPath) =>
      dirPath === ghost
        ? Promise.reject(new Error('ENOENT'))
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    rerender({ locationId: 'L1', rootPath: ROOT, currentDirectoryPath: ghost });
    await rtl.waitFor(() => assert.equal(result.current.childrenError.get(ghost), 'ENOENT'));
    await rtl.waitFor(() =>
      assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['a', 'b', 'r.txt'])
    );
    assert.equal(result.current.childrenError.has(ghost), true, 'the failure outlives the re-validation');

    // The blanket refresh must not re-read a failure that renders no row —
    // and the root's fresh listing drops it for good.
    listDirectoryImpl = null;
    calls = [];
    rtl.act(() => refreshApi?.refreshTree());
    await rtl.waitFor(() => assert.equal(listed(ROOT), 1));
    await flush();
    assert.equal(listed(ghost), 0);
    await rtl.waitFor(() => assert.equal(result.current.childrenError.has(ghost), false));

    // The root itself is always retried when its own listing failed: its
    // error row is on screen whatever any listing says.
    listDirectoryImpl = (dirPath) =>
      dirPath === ROOT
        ? Promise.reject(new Error('EBUSY'))
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    rtl.act(() => refreshApi?.refreshTree());
    await rtl.waitFor(() => assert.equal(result.current.childrenError.get(ROOT), 'EBUSY'));
    listDirectoryImpl = null;
    calls = [];
    rtl.act(() => refreshApi?.refreshTree());
    await rtl.waitFor(() => assert.equal(listed(ROOT), 1));
    assert.equal(listed(ghost), 0);
    await rtl.waitFor(() => assert.equal(result.current.childrenError.has(ROOT), false));
  });

  it('moves expansion to a renamed folder and re-reads its subtree under the new name', async () => {
    const A2 = `${ROOT}\\a2`;
    const X2 = `${A2}\\x`;
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));
    rtl.act(() => result.current.toggle(X));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(X)?.length, 1));

    folders.set(ROOT, [dir(ROOT, 'a2'), dir(ROOT, 'b'), file(ROOT, 'r.txt')]);
    folders.set(A2, [dir(A2, 'x'), file(A2, 'a.txt')]);
    folders.set(X2, [file(X2, 'x.txt')]);
    folders.delete(A);
    folders.delete(X);
    calls = [];

    rtl.act(() => result.current.relocate(A, A2));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(X2)?.length, 1));
    assert.deepEqual(
      [...result.current.expanded].sort(),
      [ROOT, A2, X2].sort(),
      'what was expanded stays expanded'
    );
    assert.equal(result.current.childrenByPath.has(A), false, 'old entry paths are dead');
    assert.equal(result.current.childrenByPath.has(X), false);
    // Only the renamed subtree is re-read; the parent is the caller's job
    // (DirectoryTree reloads it right after `relocate`).
    assert.deepEqual([...calls].sort(), [A2, X2]);
  });

  it('drops everything on a location switch, including an old listing still in flight', async () => {
    const slow = deferred<DirEntry[]>();
    const OTHER = 'D:\\other';
    folders.set(OTHER, [file(OTHER, 'o.txt')]);
    listDirectoryImpl = (dirPath) =>
      dirPath === ROOT
        ? slow.promise
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    const { result, rerender } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(listed(ROOT), 1));
    assert.equal(result.current.loading.has(ROOT), true);

    rerender({ locationId: 'L2', rootPath: OTHER, currentDirectoryPath: OTHER });
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(OTHER)?.length, 1));

    // The previous location's root listing arrives last: it must not land in
    // the new location's cache.
    await rtl.act(async () => {
      slow.resolve([file(ROOT, 'late.txt')]);
    });
    assert.deepEqual([...result.current.childrenByPath.keys()], [OTHER]);
    assert.deepEqual([...result.current.expanded], [OTHER]);
    assert.equal(result.current.loading.size, 0);
  });

  it('forgets a sub-folder that vanished from its parent’s fresh listing', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));

    folders.set(ROOT, [dir(ROOT, 'b'), file(ROOT, 'r.txt')]);
    rtl.act(() => result.current.reloadChildren(ROOT));
    await rtl.waitFor(() =>
      assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['b', 'r.txt'])
    );
    assert.equal(result.current.childrenByPath.has(A), false, 'cached subtree dropped');
    assert.equal(result.current.expanded.has(A), false);

    // A folder created later under the SAME name starts from a clean slate.
    folders.set(ROOT, [dir(ROOT, 'a'), dir(ROOT, 'b'), file(ROOT, 'r.txt')]);
    folders.set(A, []);
    rtl.act(() => result.current.reloadChildren(ROOT));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    assert.equal(result.current.childrenByPath.has(A), false, 'lazy again');
    assert.equal(result.current.expanded.has(A), false);
  });

  it('discards a listing that lands after its folder vanished from the parent', async () => {
    const slow = deferred<DirEntry[]>();
    listDirectoryImpl = (dirPath) =>
      dirPath === A
        ? slow.promise
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    assert.equal(result.current.loading.has(A), true);

    // `a` is deleted elsewhere while its listing is still on the wire.
    folders.set(ROOT, [dir(ROOT, 'b'), file(ROOT, 'r.txt')]);
    rtl.act(() => result.current.reloadChildren(ROOT));
    await rtl.waitFor(() =>
      assert.deepEqual(names(result.current.childrenByPath.get(ROOT)), ['b', 'r.txt'])
    );
    await rtl.act(async () => {
      slow.resolve([file(A, 'late.txt')]);
    });
    assert.equal(result.current.childrenByPath.has(A), false);
    assert.equal(result.current.loading.has(A), false);
    assert.equal(result.current.expanded.has(A), false);
  });

  it('keeps the last good listing when a re-read fails, and clears the error on success', async () => {
    const { result } = mount(atRoot());
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(ROOT)?.length, 3));
    rtl.act(() => result.current.toggle(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenByPath.get(A)?.length, 2));

    listDirectoryImpl = (dirPath) =>
      dirPath === A
        ? Promise.reject(new Error('EBUSY: device'))
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    rtl.act(() => result.current.reloadChildren(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenError.get(A), 'EBUSY: device'));
    assert.deepEqual(names(result.current.childrenByPath.get(A)), ['x', 'a.txt'], 'rows stay');
    assert.equal(result.current.loading.has(A), false);

    listDirectoryImpl = null;
    rtl.act(() => result.current.reloadChildren(A));
    await rtl.waitFor(() => assert.equal(result.current.childrenError.has(A), false));
    assert.equal(listed(A), 3);
  });

  it('load-success drops the error of a sub-folder the fresh listing no longer reaches', () => {
    const gone = `${ROOT}\\gone`;
    const before: DirectoryTreeState = {
      expanded: new Set([ROOT, A]),
      // `a` was listed before `x` existed; `x` was then revealed and failed.
      childrenByPath: new Map([
        [ROOT, [dir(ROOT, 'a')]],
        [A, [file(A, 'a.txt')]],
      ]),
      childrenError: new Map([
        [X, 'EBUSY'],
        [gone, 'ENOENT'],
        [B, 'EACCES'],
      ]),
      loading: new Set([A]),
    };

    const after = directoryTreeReducer(before, {
      type: 'load-success',
      path: A,
      children: [file(A, 'a.txt')],
    });
    assert.deepEqual(
      [...after.childrenError.keys()],
      [gone, B],
      "x went with a's listing; failures of other folders are untouched"
    );
    assert.equal(after.loading.has(A), false);
    assert.deepEqual(names(after.childrenByPath.get(A)), ['a.txt']);
  });
});

describe('orphanedLoadErrors', () => {
  it('keeps a failed folder that is still listed, or that sits below one that is', () => {
    const gone = `${ROOT}\\gone`;
    const children = [dir(ROOT, 'a'), file(ROOT, 'r.txt')];
    assert.deepEqual(
      orphanedLoadErrors([A, X, gone, `${ROOT}\\r.txt`], ROOT, children),
      [gone, `${ROOT}\\r.txt`],
      'a and x (below a) stay; a folder the listing lost and one a file replaced go'
    );
    assert.deepEqual(
      orphanedLoadErrors([B, X], A, children),
      [],
      "failures of other folders are none of this listing's business"
    );
  });
});

describe('useDirectoryTreeModel (unmount)', () => {
  it('stops listening to the watcher and to refreshTree once unmounted', async () => {
    const view = mount(atRoot());
    await rtl.waitFor(() => assert.equal(view.result.current.childrenByPath.get(ROOT)?.length, 3));
    assert.equal(dirChangedListeners.length, 1, 'exactly one watcher subscription');
    // The bridge outlives the tree: the provider still holds the function the
    // tree registered, so a late call must reach nothing.
    const bridge = refreshApi;
    assert.ok(bridge);

    view.unmount();
    assert.equal(dirChangedListeners.length, 0, 'watcher subscription released');

    calls = [];
    rtl.act(() => bridge.refreshTree());
    await settle(50);
    assert.deepEqual(calls, [], 'no tree is registered any more');
  });
});
