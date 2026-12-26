import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { DirEntry, SidecarIssue, SidecarReadResult } from '../../shared/ipc-types';
import type { DirectoryContentContextValue } from './DirectoryContentContextProvider';

const require_ = createRequire(__filename);
const savedCache = new Map<string, NodeJS.Module | undefined>();
let cleanupDom: (() => void) | undefined;
let Provider!: typeof import('./DirectoryContentContextProvider').DirectoryContentContextProvider;
let useContent!: typeof import('./DirectoryContentContextProvider').useDirectoryContentContext;
let observed: DirectoryContentContextValue | undefined;
let currentDir = 'C:\\root';
let depth = 1;
/** The "show hidden files" setting the mocked store hands to the provider. */
let showHiddenFiles = false;
let entries: DirEntry[] = [];
let depthSidecars: SidecarReadResult['sidecars'] = {};
let bulkSidecars: SidecarReadResult['sidecars'] = {};
let issues: SidecarIssue[] = [];
let depthCalls: unknown[][] = [];
let bulkCalls: unknown[][] = [];
/** When set, the depth-one sidecar read rejects with this error. */
let sidecarsFailure: Error | null = null;
/** Optional per-test override for the depth-one sidecar response. */
let readSidecarsDetailedImpl:
  | ((dirPath: string, names: string[]) => Promise<SidecarReadResult>)
  | null = null;
/** Watcher subscriptions the provider holds right now. */
let dirChangedListeners: Array<(ev: { rootPath: string; paths: string[] }) => void> = [];
/** Overridable so a test can hold one directory's listing pending. */
let listDirectoryImpl: (
  dirPath: string,
  options?: { limit?: number }
) => Promise<DirEntry[]> = async () => entries;
/** Folder-meta writes issued by the provider (view mode / entry size). */
let metaWrites: { dirPath: string; patch: Record<string, unknown> }[] = [];
/** When set, writeFolderMeta rejects with this error. */
let metaWriteFailure: Error | null = null;
let notices: string[] = [];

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

function entry(dir: string, name: string): DirEntry {
  return {
    name,
    path: `${dir}\\${name}`,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: '2026-01-01T00:00:00.000Z',
    extension: 'txt',
  };
}

function corrupt(dir: string): SidecarIssue {
  return {
    kind: 'corrupt',
    reason: 'invalid-json',
    dirPath: dir,
    sidecarPath: `${dir}\\.whale\\wsd.json`,
    sha256: 'a'.repeat(64),
    size: 4,
  };
}

before(() => {
  cleanupDom = globalJsdom();
  injectMock('-/services/ipc-api', {
    ipcApi: {
      listDirectory: (dirPath: string, options?: { limit?: number }) =>
        listDirectoryImpl(dirPath, options),
      readSidecarsDetailed: async (dirPath: string, names: string[]) => {
        depthCalls.push([dirPath, names]);
        if (sidecarsFailure) throw sidecarsFailure;
        if (readSidecarsDetailedImpl) {
          return readSidecarsDetailedImpl(dirPath, names);
        }
        return { sidecars: depthSidecars, issues };
      },
      listDirectoryRecursive: async () => entries,
      readSidecardsForPathsDetailed: async (...args: unknown[]) => {
        bulkCalls.push(args);
        return { sidecars: bulkSidecars, issues };
      },
      readFolderMeta: async () => ({}),
      writeFolderMeta: async (
        dirPath: string,
        patch: Record<string, unknown>
      ) => {
        metaWrites.push({ dirPath, patch });
        if (metaWriteFailure) throw metaWriteFailure;
      },
      onDirChanged: (cb: (ev: { rootPath: string; paths: string[] }) => void) => {
        dirChangedListeners.push(cb);
        return () => {
          dirChangedListeners = dirChangedListeners.filter((l) => l !== cb);
        };
      },
    },
  });
  injectMock('-/services/app-notice', {
    notifyApp: (message: string) => {
      notices.push(message);
    },
  });
  injectMock('./CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({ currentDirectoryPath: currentDir }),
  });
  injectMock('react-redux', {
    useSelector: (selector: (state: unknown) => unknown) =>
      selector({ settings: { viewDepth: depth, showHiddenFiles } }),
  });
  // The provider now translates its sidecar-read failure notice, so the bare
  // jsdom harness needs a `t` implementation instead of the real i18n context.
  injectMock('react-i18next', {
    useTranslation: () => ({ t: (key: string) => key }),
  });
  const loaded = require_('./DirectoryContentContextProvider') as typeof import('./DirectoryContentContextProvider');
  Provider = loaded.DirectoryContentContextProvider;
  useContent = loaded.useDirectoryContentContext;
});

afterEach(() => {
  cleanup();
  observed = undefined;
  currentDir = 'C:\\root';
  depth = 1;
  showHiddenFiles = false;
  entries = [];
  depthSidecars = {};
  bulkSidecars = {};
  issues = [];
  depthCalls = [];
  bulkCalls = [];
  sidecarsFailure = null;
  readSidecarsDetailedImpl = null;
  listDirectoryImpl = async () => entries;
  metaWrites = [];
  metaWriteFailure = null;
  notices = [];
  dirChangedListeners = [];
});

after(() => {
  cleanupDom?.();
  for (const [modulePath, original] of savedCache) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  delete require_.cache[require_.resolve('./DirectoryContentContextProvider')];
});

function Probe() {
  observed = useContent();
  return null;
}

function renderProvider() {
  return render(
    <Provider>
      <Probe />
    </Provider>
  );
}

describe('DirectoryContentContextProvider flat listing cap', () => {
  const { MAX_DIRECTORY_ENTRIES } = require_(
    '../../shared/recursive-limits'
  ) as typeof import('../../shared/recursive-limits');

  it('asks the main process for at most MAX_DIRECTORY_ENTRIES entries', async () => {
    const calls: unknown[][] = [];
    listDirectoryImpl = (dirPath: string, options?: { limit?: number }) => {
      calls.push([dirPath, options]);
      return Promise.resolve([]);
    };
    renderProvider();
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(calls[0], [currentDir, { limit: MAX_DIRECTORY_ENTRIES }]);
  });

  it('flags a flat listing that came back at the cap', async () => {
    entries = Array.from({ length: MAX_DIRECTORY_ENTRIES }, (_, i) =>
      entry(currentDir, `f${i}.txt`)
    );
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, MAX_DIRECTORY_ENTRIES));
    assert.equal(observed?.flatTruncated, true);
  });

  it('clears the flag below the cap and when the last location is removed', async () => {
    entries = Array.from({ length: MAX_DIRECTORY_ENTRIES }, (_, i) =>
      entry(currentDir, `f${i}.txt`)
    );
    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.flatTruncated, true));
    // Navigate to a directory with fewer entries than the cap.
    entries = [entry(currentDir, 'only.txt')];
    await observed?.refresh();
    await waitFor(() => assert.equal(observed?.entries.length, 1));
    assert.equal(observed?.flatTruncated, false);
    // Losing the last location (`currentDirectoryPath` → '') resets it too.
    entries = Array.from({ length: MAX_DIRECTORY_ENTRIES }, (_, i) =>
      entry(currentDir, `f${i}.txt`)
    );
    await observed?.refresh();
    await waitFor(() => assert.equal(observed?.flatTruncated, true));
    currentDir = '';
    view.rerender(
      <Provider>
        <Probe />
      </Provider>
    );
    await waitFor(() => assert.equal(observed?.entries.length, 0));
    assert.equal(observed?.flatTruncated, false);
  });
});

describe('DirectoryContentContextProvider sidecar issues', () => {
  it('exposes depth-one issues and healthy tags, then clears issues on refresh', async () => {
    entries = [entry(currentDir, 'a.txt')];
    depthSidecars = { 'a.txt': { tags: ['healthy'] } };
    issues = [corrupt(currentDir)];
    renderProvider();
    await waitFor(() => assert.equal(observed?.sidecarIssues?.length, 1));
    assert.deepEqual(observed?.tagsByName.get(entries[0].path), ['healthy']);
    issues = [];
    await observed?.refresh();
    await waitFor(() => assert.deepEqual(observed?.sidecarIssues, []));
    assert.deepEqual(observed?.tagsByName.get(entries[0].path), ['healthy']);
    assert.equal(depthCalls.length, 2);
  });

  it('keeps content projections stable when only sort order changes', async () => {
    entries = [entry(currentDir, 'b.txt'), entry(currentDir, 'a.txt')];
    depthSidecars = {
      'a.txt': { tags: ['alpha'], description: 'A' },
      'b.txt': { tags: ['geo:31.2,121.5'], description: 'B' },
    };
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, 2));
    const before = observed;
    assert.ok(before);

    act(() => before.setSort({ key: 'name', dir: 'desc' }));

    await waitFor(() => assert.equal(observed?.sort.dir, 'desc'));
    assert.deepEqual(observed?.entries.map((item) => item.name), ['b.txt', 'a.txt']);
    assert.notEqual(observed?.entries, before.entries);
    assert.equal(observed?.tagsByName, before.tagsByName);
    assert.equal(observed?.descByName, before.descByName);
    assert.equal(observed?.geoByName, before.geoByName);
  });

  it('patches recursive sidecars in place without any new directory or sidecar IPC', async () => {
    depth = 2;
    const a = entry(currentDir, 'a.txt');
    const b = entry(currentDir, 'b.txt');
    entries = [a, b];
    bulkSidecars = {
      [a.path]: { tags: ['old-a'] },
      [b.path]: { tags: ['old-b'], description: 'keep' },
    };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.tagsByName.get(a.path), ['old-a']));
    const entriesBefore = observed!.entries;
    const bulkReadsBefore = bulkCalls.length;

    act(() => {
      observed!.applySidecarUpdates([
        {
          path: a.path,
          meta: {
            tags: ['new-a', 'geo:30.1,120.2'],
            description: 'local',
          },
        },
      ]);
    });

    assert.deepEqual(observed!.tagsByName.get(a.path), ['new-a', 'geo:30.1,120.2']);
    assert.deepEqual(observed!.tagsByName.get(b.path), ['old-b']);
    assert.equal(observed!.descByName.get(a.path), 'local');
    assert.deepEqual(observed!.geoByName.get(a.path), { lat: 30.1, lng: 120.2 });
    assert.equal(observed!.descByName.get(b.path), 'keep');
    assert.strictEqual(observed!.entries, entriesBefore, 'entry objects and order stay stable');
    assert.equal(bulkCalls.length, bulkReadsBefore, 'no bulk sidecar re-read');
    assert.equal(depthCalls.length, 0, 'no depth-one fallback read');
  });

  it('a description-only patch keeps the tags in the mirror, like the write on disk does', async () => {
    const a = entry(currentDir, 'a.txt');
    entries = [a];
    depthSidecars = { 'a.txt': { tags: ['idea', 'wip'], description: 'old' } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.tagsByName.get(a.path), ['idea', 'wip']));

    // The properties tray saves `{ description }` and nothing else.
    act(() => {
      observed!.applySidecarUpdates([{ path: a.path, meta: { description: 'edited' } }]);
    });

    // Without the merge the list showed the file as tagless until the next
    // refresh, which read as "the description save removed the tags".
    assert.deepEqual(observed!.tagsByName.get(a.path), ['idea', 'wip']);
    assert.equal(observed!.descByName.get(a.path), 'edited');
  });

  it('keeps a completed local patch when an in-flight refresh returns an older snapshot', async () => {
    const a = entry(currentDir, 'a.txt');
    entries = [a];
    depthSidecars = { 'a.txt': { tags: ['old'] } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.tagsByName.get(a.path), ['old']));

    let releaseSidecars!: (value: SidecarReadResult) => void;
    readSidecarsDetailedImpl = () =>
      new Promise<SidecarReadResult>((resolve) => {
        releaseSidecars = resolve;
      });
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = observed!.refresh();
    });
    await waitFor(() => assert.equal(depthCalls.length, 2));

    act(() => {
      observed!.applySidecarUpdates([
        { path: a.path, meta: { tags: ['new'], description: 'saved' } },
      ]);
    });
    releaseSidecars({ sidecars: { 'a.txt': { tags: ['old'] } }, issues: [] });
    await act(() => refreshPromise);

    assert.deepEqual(observed!.tagsByName.get(a.path), ['new']);
    assert.equal(observed!.descByName.get(a.path), 'saved');
  });

  it('keeps a local patch when overlapping refreshes finish out of order', async () => {
    const a = entry(currentDir, 'a.txt');
    entries = [a];
    depthSidecars = { 'a.txt': { tags: ['old'] } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.tagsByName.get(a.path), ['old']));

    const pendingReads: ((value: SidecarReadResult) => void)[] = [];
    readSidecarsDetailedImpl = () =>
      new Promise<SidecarReadResult>((resolve) => {
        pendingReads.push(resolve);
      });
    let firstRefresh!: Promise<void>;
    let secondRefresh!: Promise<void>;
    act(() => {
      firstRefresh = observed!.refresh();
    });
    await waitFor(() => assert.equal(pendingReads.length, 1));
    act(() => {
      secondRefresh = observed!.refresh();
    });
    await waitFor(() => assert.equal(pendingReads.length, 2));
    act(() => {
      observed!.applySidecarUpdates([
        { path: a.path, meta: { tags: ['new'], description: 'saved' } },
      ]);
    });

    await act(async () => {
      pendingReads[1]({ sidecars: { 'a.txt': { tags: ['old-second'] } }, issues: [] });
      await secondRefresh;
    });
    await act(async () => {
      pendingReads[0]({ sidecars: { 'a.txt': { tags: ['old-first'] } }, issues: [] });
      await firstRefresh;
    });

    assert.deepEqual(observed!.tagsByName.get(a.path), ['new']);
    assert.equal(observed!.descByName.get(a.path), 'saved');
  });

  it('lets a refresh started after the save observe newer external metadata', async () => {
    const a = entry(currentDir, 'a.txt');
    entries = [a];
    depthSidecars = { 'a.txt': { tags: ['old'] } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.tagsByName.get(a.path), ['old']));

    act(() => {
      observed!.applySidecarUpdates([
        { path: a.path, meta: { tags: ['saved-local'] } },
      ]);
    });
    depthSidecars = { 'a.txt': { tags: ['external-newer'] } };
    await act(() => observed!.refresh());

    assert.deepEqual(observed!.tagsByName.get(a.path), ['external-newer']);
  });

  it('clears a previous directory issue during navigation', async () => {
    issues = [corrupt(currentDir)];
    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.sidecarIssues?.length, 1));
    currentDir = 'C:\\next';
    issues = [];
    view.rerender(
      <Provider>
        <Probe />
      </Provider>
    );
    await waitFor(() => assert.equal(depthCalls.length, 2));
    await waitFor(() => assert.deepEqual(observed?.sidecarIssues, []));
    assert.equal(depthCalls[1][0], currentDir);
  });

  it('reads the root wsd when a recursive scan is empty', async () => {
    depth = 2;
    issues = [corrupt(currentDir)];
    renderProvider();
    await waitFor(() => assert.equal(depthCalls.length, 1));
    assert.deepEqual(depthCalls[0], [currentDir, []]);
    assert.equal(bulkCalls.length, 0);
    await waitFor(() => assert.deepEqual(observed?.sidecarIssues, issues));
  });

  it('uses the detailed bulk API and preserves recursive sidecars', async () => {
    depth = 3;
    entries = [entry(currentDir, 'nested.txt')];
    bulkSidecars = { [entries[0].path]: { tags: ['bulk'] } };
    issues = [corrupt(currentDir)];
    renderProvider();
    await waitFor(() => assert.equal(bulkCalls.length, 1));
    assert.deepEqual(bulkCalls[0], [[entries[0].path]]);
    assert.deepEqual(observed?.tagsByName.get(entries[0].path), ['bulk']);
    assert.deepEqual(observed?.sidecarIssues, issues);
  });

  it('prunes hidden descendants from recursive entries and sidecar reads', async () => {
    depth = 2;
    const hiddenDir = {
      ...entry(currentDir, '.hidden'),
      isDirectory: true,
      isFile: false,
    };
    const hiddenChild = entry(`${currentDir}\\.hidden`, 'secret.txt');
    const visible = entry(currentDir, 'visible.txt');
    entries = [hiddenDir, hiddenChild, visible];
    renderProvider();
    await waitFor(() => assert.equal(bulkCalls.length, 1));
    assert.deepEqual(bulkCalls[0], [[visible.path]]);
    assert.deepEqual(observed?.entries.map((item) => item.path), [visible.path]);
  });

  it('never lists the .whale sidecar folder, even with hidden files shown', async () => {
    showHiddenFiles = true;
    const whaleDir = { ...entry(currentDir, '.whale'), isDirectory: true, isFile: false };
    entries = [entry(currentDir, '.gitignore'), whaleDir, entry(currentDir, 'a.txt')];
    renderProvider();
    await waitFor(() => assert.equal(observed?.loading, false));
    assert.deepEqual(
      observed?.entries.map((item) => item.name),
      ['.gitignore', 'a.txt']
    );
    assert.deepEqual(observed?.dirs, []);
    // The sidecar read is keyed by the listed names: `.whale` is the folder
    // the sidecars are read FROM, never one they describe.
    assert.deepEqual(depthCalls[0], [currentDir, ['.gitignore', 'a.txt']]);
  });

  it('prunes .whale from recursive entries with hidden files shown', async () => {
    depth = 2;
    showHiddenFiles = true;
    const whaleDir = { ...entry(currentDir, '.whale'), isDirectory: true, isFile: false };
    const sidecar = entry(`${currentDir}\\.whale`, 'wsd.json');
    const visible = entry(currentDir, 'visible.txt');
    entries = [whaleDir, sidecar, visible];
    renderProvider();
    await waitFor(() => assert.equal(bulkCalls.length, 1));
    assert.deepEqual(bulkCalls[0], [[visible.path]]);
    assert.deepEqual(observed?.entries.map((item) => item.path), [visible.path]);
  });

  it('ignores a stale listing that resolves after the next directory', async () => {
    currentDir = 'C:\\slow';
    const slowEntry = entry(currentDir, 'slow.txt');
    const fastEntry = entry('C:\\fast', 'fast.txt');
    const slow = { resolve: null as ((value: DirEntry[]) => void) | null };
    listDirectoryImpl = (dirPath) =>
      dirPath === 'C:\\slow'
        ? new Promise<DirEntry[]>((resolve) => {
            slow.resolve = resolve;
          })
        : Promise.resolve([fastEntry]);

    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.loading, true));

    currentDir = 'C:\\fast';
    view.rerender(
      <Provider>
        <Probe />
      </Provider>
    );
    await waitFor(() =>
      assert.deepEqual(
        observed?.entries.map((item) => item.path),
        [fastEntry.path]
      )
    );

    // The slow directory finally answers: it must not replace the newer one.
    slow.resolve?.([slowEntry]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(
      observed?.entries.map((item) => item.path),
      [fastEntry.path],
      'stale load must not overwrite the current directory'
    );
    assert.equal(
      observed?.loading,
      false,
      'stale load must not clear the spinner'
    );
  });

  it('re-reads the folder on screen NOW when a refresh taken earlier is called', async () => {
    currentDir = 'C:\\first';
    listDirectoryImpl = (dirPath) =>
      Promise.resolve([entry(dirPath, dirPath === 'C:\\first' ? 'one.txt' : 'two.txt')]);
    const view = renderProvider();
    await waitFor(() =>
      assert.deepEqual(
        observed?.entries.map((item) => item.name),
        ['one.txt']
      )
    );
    // A long action (import, bulk move, packaging) starts in `first` and
    // keeps this closure until it is done.
    assert.ok(observed);
    const refreshTakenInFirst = observed.refresh;

    currentDir = 'C:\\second';
    view.rerender(
      <Provider>
        <Probe />
      </Provider>
    );
    await waitFor(() =>
      assert.deepEqual(
        observed?.entries.map((item) => item.name),
        ['two.txt']
      )
    );

    depthCalls = [];
    await refreshTakenInFirst();
    await waitFor(() => assert.equal(depthCalls.length, 1));
    assert.equal(
      depthCalls[0][0],
      currentDir,
      'the list must not jump back to the folder the action started in'
    );
    assert.deepEqual(
      observed?.entries.map((item) => item.name),
      ['two.txt']
    );
  });

  it('coalesces a burst of external changes into one re-read of the folder on screen', async () => {
    entries = [entry(currentDir, 'a.txt')];
    renderProvider();
    await waitFor(() => assert.equal(observed?.loading, false));
    assert.equal(dirChangedListeners.length, 1, 'one watcher subscription');

    depthCalls = [];
    act(() => {
      for (const listener of [...dirChangedListeners]) {
        // Changes keep coming: one long copy job, many events.
        listener({ rootPath: currentDir, paths: ['a.txt'] });
        listener({ rootPath: currentDir, paths: ['b.txt'] });
        listener({ rootPath: currentDir, paths: ['c.txt'] });
        // Another location's watcher is not ours.
        listener({ rootPath: 'D:\\elsewhere', paths: ['x.txt'] });
      }
    });
    // Wait for the debounced re-read itself rather than for a fixed span: the
    // 450 ms that stood here left 150 ms of slack around the 300 ms debounce
    // and turned into false failures on a loaded runner.
    await waitFor(() => assert.equal(depthCalls.length, 1));
    assert.equal(depthCalls[0][0], currentDir);
    // ...and the rest of the burst window passes without a second re-read.
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(depthCalls.length, 1, 'the whole burst costs one re-read');
  });

  it('reports a sidecar read failure instead of rendering the folder as untagged', async () => {
    entries = [entry(currentDir, 'a.txt')];
    depthSidecars = { 'a.txt': { tags: ['trip'] } };
    sidecarsFailure = new Error('EIO: sidecar read failed');
    renderProvider();
    await waitFor(() => assert.equal(observed?.sidecarIssues?.length, 1));
    // The issue is recorded so the tag-health surface can show it...
    const [issue] = observed?.sidecarIssues ?? [];
    assert.equal(issue?.kind, 'unreadable');
    assert.equal(issue?.dirPath, currentDir);
    // ...and the entries are still listed (the failure is metadata-only).
    assert.deepEqual(
      observed?.entries.map((item) => item.name),
      ['a.txt']
    );
    assert.equal(observed?.tagsByName.get(entries[0].path), undefined);
    sidecarsFailure = null;
  });

  it('reports a folder-meta write failure without undoing the optimistic view', async () => {
    entries = [entry(currentDir, 'a.txt')];
    // A real failure (not a folder that may only be read — see the next
    // tests): the user has to learn that the view will not be remembered.
    metaWriteFailure = new Error('EIO: disk I/O error');
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      renderProvider();
      await waitFor(() => assert.equal(observed?.loading, false));

      observed?.setViewMode('grid');
      await waitFor(() => assert.equal(metaWrites.length, 1));
      await waitFor(() => assert.equal(notices.length, 1));

      assert.deepEqual(metaWrites[0], {
        dirPath: currentDir,
        patch: { perspective: 'grid' },
      });
      assert.equal(
        observed?.viewMode,
        'grid',
        'the failed persist must not revert the in-memory switch'
      );

      // A second failure in the same mount must not spam the user.
      observed?.setEntrySize(200);
      // The entry-size write is debounced by 400 ms: wait for it to land
      // rather than for a fixed span that a loaded runner can overrun.
      await waitFor(() => assert.equal(metaWrites.length, 2));
      assert.deepEqual(metaWrites[1], {
        dirPath: currentDir,
        patch: { entrySize: 200 },
      });
      assert.equal(notices.length, 1, 'only one notice per mount');
      assert.ok(
        warnings.some((args) =>
          /failed to persist the folder view preference/.test(String(args[0]))
        ),
        'each failed write is logged'
      );
    } finally {
      console.warn = originalWarn;
      metaWriteFailure = null;
    }
  });

  it('keeps the session view and stays silent when the folder may only be read', async () => {
    entries = [entry(currentDir, 'a.txt')];
    // What main's assertWritable answers for a read-only location (a share
    // this account may only view), as the IPC hands it to the renderer.
    metaWriteFailure = new Error(
      "Error invoking remote method 'folderMeta:write': Error: Refused: the location containing this path is read-only (C:\\root)"
    );
    renderProvider();
    await waitFor(() => assert.equal(observed?.loading, false));

    observed?.setViewMode('grid');
    await waitFor(() => assert.equal(metaWrites.length, 1));
    observed?.setEntrySize(200);
    await waitFor(() => assert.equal(metaWrites.length, 2));
    // Both rejections land a tick after their write: let them before judging.
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(observed?.viewMode, 'grid', 'the view still switches for the session');
    assert.equal(observed?.entrySize, 200);
    assert.deepEqual(notices, [], 'a folder that may only be read is not a failure to report');
  });

  it('is equally quiet when the medium itself refuses the write (EACCES)', async () => {
    entries = [entry(currentDir, 'a.txt')];
    metaWriteFailure = new Error("EACCES: permission denied, mkdir 'C:\\root\\.whale'");
    renderProvider();
    await waitFor(() => assert.equal(observed?.loading, false));

    observed?.setViewMode('grid');
    await waitFor(() => assert.equal(metaWrites.length, 1));
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(observed?.viewMode, 'grid');
    assert.deepEqual(notices, []);
  });
});
