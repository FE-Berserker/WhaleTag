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
/** Watcher subscriptions the provider holds right now. */
let dirChangedListeners: Array<(ev: { rootPath: string; paths: string[] }) => void> = [];
/** Overridable so a test can hold one directory's listing pending. */
let listDirectoryImpl: (dirPath: string) => Promise<DirEntry[]> = async () =>
  entries;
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
      listDirectory: (dirPath: string) => listDirectoryImpl(dirPath),
      readSidecarsDetailed: async (...args: unknown[]) => {
        depthCalls.push(args);
        if (sidecarsFailure) throw sidecarsFailure;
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
    metaWriteFailure = new Error('EROFS: read-only file system');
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
});
