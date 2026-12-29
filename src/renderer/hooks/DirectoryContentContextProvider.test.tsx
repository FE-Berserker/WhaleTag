import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { CompactDirectory } from '../../shared/directory-stream';
import type { DirEntry, SidecarIssue, SidecarReadResult } from '../../shared/ipc-types';
import type { DirectoryContentContextValue } from './DirectoryContentContextProvider';
import type { CurrentLocationContextValue } from './CurrentLocationContextProvider';

const require_ = createRequire(__filename);
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
const savedCache = new Map<string, NodeJS.Module | undefined>();
let cleanupDom: (() => void) | undefined;
let Provider!: typeof import('./DirectoryContentContextProvider').DirectoryContentContextProvider;
let useContent!: typeof import('./DirectoryContentContextProvider').useDirectoryContentContext;
let observed: DirectoryContentContextValue | undefined;
let currentDir = 'C:\\root';
let reveal: CurrentLocationContextValue['reveal'];
let depth = 1;
/** The "show hidden files" setting the mocked store hands to the provider. */
let showHiddenFiles = false;
let entries: DirEntry[] = [];
let depthSidecars: SidecarReadResult['sidecars'] = {};
let bulkSidecars: SidecarReadResult['sidecars'] = {};
let issues: SidecarIssue[] = [];
let depthCalls: unknown[][] = [];
let previews: Array<((data: string) => void) | undefined> = [];
let changedNames: string[][] = [];
let bulkCalls: unknown[][] = [];
let recursiveCalls: unknown[][] = [];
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
) => Promise<DirEntry[] | CompactDirectory | { complete: number }> = async () => entries;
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

function ownership(dir: string): SidecarIssue {
  return {
    kind: 'ownership',
    dirPath: dir,
    sidecarPath: dir + '\\.whale\\wsd.json',
    sourceName: '02.txt',
    targetName: 'renamed.txt',
    token: 'a'.repeat(64),
    tags: ['approved'],
    readOnly: false,
  };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render, waitFor } = await import('@testing-library/react'));
  injectMock('-/services/ipc-api', {
    ipcApi: {
      directorySnapshot: async (dirPath: string, options?: { limit?: number }, preview?: (data: string) => void) => {
        previews.push(preview);
        return JSON.stringify(await listDirectoryImpl(dirPath, options));
      },
      directoryChanges: async (_dirPath: string, names: string[]) => {
        changedNames.push(names);
        return { entries: entries.filter((e) => names.includes(e.name)), total: entries.length };
      },
      directorySidecars: async (dirPath: string, names: string) => {
        depthCalls.push([dirPath, JSON.parse(names)]);
        if (sidecarsFailure) throw sidecarsFailure;
        if (readSidecarsDetailedImpl) {
          return JSON.stringify(await readSidecarsDetailedImpl(dirPath, JSON.parse(names)));
        }
        return JSON.stringify({ sidecars: depthSidecars, issues });
      },
      readSidecarsDetailed: async (dirPath: string, names: string[]) => {
        depthCalls.push([dirPath, names]);
        if (sidecarsFailure) throw sidecarsFailure;
        if (readSidecarsDetailedImpl) {
          return readSidecarsDetailedImpl(dirPath, names);
        }
        return { sidecars: depthSidecars, issues };
      },
      listDirectoryRecursive: async (...args: unknown[]) => {
        recursiveCalls.push(args);
        return entries;
      },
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
    useCurrentLocationContext: () => ({ currentDirectoryPath: currentDir, reveal }),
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
  reveal = undefined;
  depth = 1;
  showHiddenFiles = false;
  entries = [];
  depthSidecars = {};
  bulkSidecars = {};
  issues = [];
  depthCalls = [];
  previews = [];
  changedNames = [];
  bulkCalls = [];
  recursiveCalls = [];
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
  const { MAX_DIRECTORY_ENTRIES, MAX_RECURSIVE_ENTRIES } = require_(
    '../../shared/recursive-limits'
  ) as typeof import('../../shared/recursive-limits');

  it('merges large JSON tag snapshots with filename tags, coordinates and descriptions', async () => {
    entries = Array.from({ length: 512 }, (_, i) => entry(currentDir, i + ' [idea].md'));
    const last = entries[511];
    depthSidecars = { [last.name]: { tags: ['idea', 'idea', 'geo:30,120'], description: 'note' } };
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, 512));
    assert.deepEqual(observed?.tagsByName.get(last.path), ['idea', 'geo:30,120']);
    assert.deepEqual(observed?.geoByName.get(last.path), { lat: 30, lng: 120 });
    assert.equal(observed?.descByName.get(last.path), 'note');
    assert.equal(depthCalls.length, 1);
  });

  it('reuses only validated large tag projections and reads fresh attributes on return', async () => {
    const parent = currentDir;
    const files = Array.from({ length: 512 }, (_, i) => entry(parent, 'a' + i + '.txt'));
    entries = files;
    depthSidecars = { [files[0].name]: { tags: ['old'] } };
    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, 512));
    const first = observed!.tagsByName;
    currentDir = parent + '\\child';
    entries = [entry(currentDir, 'other.txt')];
    view.rerender(<Provider><Probe /></Provider>);
    await waitFor(() => assert.equal(observed?.entries.length, 1));
    currentDir = parent;
    entries = files.map((e) => ({ ...e, size: 445 }));
    view.rerender(<Provider><Probe /></Provider>);
    await waitFor(() => assert.equal(observed?.entries.length, 512));
    assert.equal(observed!.entries[0].size, 445);
    assert.ok(observed!.tagsByName === first);
    assert.equal(depthCalls.length, 3, 'reads the sidecar even for an apparent hit');
    depthSidecars = { [files[0].name]: { tags: ['new'] } };
    await act(() => observed!.refresh());
    assert.deepEqual(observed!.tagsByName.get(files[0].path), ['new']);
    entries = [...files.slice(0, 511), entry(parent, 'renamed [extra].txt')];
    await act(() => observed!.refresh());
    assert.deepEqual(observed!.tagsByName.get(entries[511].path), ['extra']);
  });

  it('refreshes compact attributes and external tags together without publishing pending rows', async () => {
    entries = Array.from({ length: 512 }, (_, i) => entry(currentDir, 'a' + i + '.txt'));
    const first = entries[0];
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, 512));
    const changed = { ...first, size: 445, modified: '2001-02-03T12:00:00.000Z' };
    const fresh = [changed, ...entries.slice(1, -1), entry(currentDir, 'renamed.txt')];
    let request: unknown;
    listDirectoryImpl = async (dir, options) => {
      request = options;
      return {
        prefix: dir + '\\', directoryCount: 0, names: fresh.map((e) => e.name),
        sizes: fresh.map((e) => e.size), modified: fresh.map((e) => e.modified),
      };
    };
    let finish!: (result: SidecarReadResult) => void;
    readSidecarsDetailedImpl = () => new Promise((resolve) => { finish = resolve; });
    let refresh!: Promise<void>;
    act(() => { refresh = observed!.refresh(); });
    await waitFor(() => assert.equal(depthCalls.length, 2));
    assert.deepEqual(request, { limit: MAX_DIRECTORY_ENTRIES + 1, showHiddenFiles: false, compact: true });
    assert.equal(previews[1], undefined);
    assert.deepEqual(depthCalls[1], [currentDir, fresh.map((e) => e.name)]);
    assert.deepEqual(observed!.entries, entries);
    finish({ sidecars: { [first.name]: { tags: ['external'] } }, issues: [] });
    await act(() => refresh);
    assert.deepEqual(observed!.entries, fresh);
    assert.deepEqual(observed!.tagsByName.get(first.path), ['external']);
    assert.equal(observed!.loading, false);
  });

  it('rejects an incomplete compact refresh before looking up tags', async () => {
    entries = [entry(currentDir, 'a.txt')];
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, 1));
    listDirectoryImpl = async () => ({
      prefix: currentDir + '\\', directoryCount: 0, names: ['a.txt'], sizes: [], modified: [],
    });
    await act(() => observed!.refresh());
    assert.equal(observed!.error, 'Invalid directory snapshot');
    assert.equal(observed!.loading, false);
    assert.equal(observed!.entries.length, 0);
    assert.equal(depthCalls.length, 1);
  });

  it('does not present untagged rows if bulk attributes finish before tags', async () => {
    const a = entry(currentDir, 'a.jpg');
    let finish!: (value: SidecarReadResult) => void;
    readSidecarsDetailedImpl = () => new Promise((resolve) => { finish = resolve; });
    listDirectoryImpl = async () => {
      previews[0]!(JSON.stringify({ head: [a], prefix: currentDir, names: [], directoryCount: 0 }));
      return { complete: 1 };
    };
    renderProvider();
    await waitFor(() => assert.equal(depthCalls.length, 1));
    assert.equal(observed?.entries.length, 0);
    await act(async () => finish({ sidecars: { 'a.jpg': { tags: ['fresh'] } }, issues: [] }));
    assert.equal(observed?.entries.length, 1);
    assert.deepEqual(observed?.tagsByName.get(a.path), ['fresh']);
  });

  it('asks for one extra visible entry to detect truncation', async () => {
    const calls: unknown[][] = [];
    listDirectoryImpl = (dirPath: string, options?: { limit?: number }) => {
      calls.push([dirPath, options]);
      return Promise.resolve([]);
    };
    renderProvider();
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(calls[0], [currentDir, {
      limit: MAX_DIRECTORY_ENTRIES + 1, showHiddenFiles: false,
    }]);
  });

  it('publishes all names with tags before the tail resolves and preserves edits made meanwhile', async () => {
    let release!: (items: DirEntry[]) => void;
    listDirectoryImpl = () => new Promise((resolve) => { release = resolve; });
    const a = entry(currentDir, 'a.jpg');
    const b = entry(currentDir, 'b.jpg');
    depthSidecars = { 'a.jpg': { tags: ['old'] } };
    renderProvider();
    await waitFor(() => assert.ok(previews[0]));
    await act(async () => previews[0]!(JSON.stringify({
      head: [a], prefix: currentDir + '\\', names: [b.name], directoryCount: 0,
    })));
    assert.equal(observed?.entries.length, 2);
    assert.equal(observed?.entries[1].metadataPending, true);
    assert.equal(observed?.loading, true);
    assert.deepEqual(observed?.tagsByName.get(a.path), ['old']);
    act(() => observed!.applySidecarUpdates([{ path: a.path, meta: { tags: ['new'] } }]));
    await act(async () => release([a, b]));
    assert.equal(observed?.loading, false);
    assert.deepEqual(observed?.entries, [a, b]);
    assert.deepEqual(observed?.tagsByName.get(a.path), ['new']);
    assert.equal(depthCalls.length, 1);
  });

  it('merges attribute batches without recomputing tags or replacing the head', async () => {
    let release!: () => void;
    listDirectoryImpl = () => new Promise((resolve) => { release = () => resolve({ complete: 3 }); });
    const a = entry(currentDir, 'a.txt');
    renderProvider();
    await waitFor(() => assert.ok(previews[0]));
    const send = (message: unknown) => previews[0]!(JSON.stringify(message));
    await act(async () => send({ head: [a], prefix: currentDir + '\\', names: ['b.txt', 'c.txt'], directoryCount: 0 }));
    const { entries: initial, tagsByName } = observed!;
    await act(async () => {
      send({ offset: 1, sizes: [12], modified: [a.modified] });
      send({ offset: 2, sizes: [25], modified: [a.modified] });
      release();
    });
    assert.equal(initial[1].metadataPending, true);
    assert.deepEqual(observed!.entries.map((e) => e.size), [1, 12, 25]);
    assert.ok(!observed!.entries.some((e) => e.metadataPending));
    assert.strictEqual(observed!.entries[0], initial[0]);
    assert.strictEqual(observed!.tagsByName, tagsByName);
    assert.equal(depthCalls.length, 1);
  });

  it('retries without streaming if a batch is lost', async () => {
    const a = entry(currentDir, 'a.txt');
    listDirectoryImpl = async () => previews.length === 1 ? { complete: 1 } : [a];
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries[0]?.name, a.name));
    assert.equal(previews.length, 2);
    assert.equal(previews[1], undefined);
    assert.equal(observed?.loading, false);
  });

  it('ignores late previews and completed snapshots after navigation', async () => {
    let release!: (items: DirEntry[]) => void;
    const old = currentDir;
    listDirectoryImpl = (dir) => dir === old
      ? new Promise((resolve) => { release = resolve; })
      : Promise.resolve([entry(dir, 'current.txt')]);
    const view = renderProvider();
    await waitFor(() => assert.ok(previews[0]));
    currentDir = 'C:\\other';
    view.rerender(<Provider><Probe /></Provider>);
    await waitFor(() => assert.equal(observed?.entries[0]?.name, 'current.txt'));
    await act(async () => {
      previews[0]!(JSON.stringify([entry(old, 'stale.txt')]));
      release([entry(old, 'stale.txt')]);
    });
    assert.equal(observed?.entries[0]?.name, 'current.txt');
    assert.equal(depthCalls.length, 1);
  });

  it('does not flag a flat listing with exactly the cap', async () => {
    entries = Array.from({ length: MAX_DIRECTORY_ENTRIES }, (_, i) =>
      entry(currentDir, `f${i}.txt`)
    );
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, MAX_DIRECTORY_ENTRIES));
    assert.equal(observed?.flatTruncated, false);
  });

  it('checks the extra recursive entry without including it in the view or sidecar read', async () => {
    depth = 2;
    entries = Array.from({ length: MAX_RECURSIVE_ENTRIES }, (_, i) =>
      entry(currentDir, `f${i}.txt`)
    );
    renderProvider();
    await waitFor(() => assert.equal(observed?.entries.length, MAX_RECURSIVE_ENTRIES));
    assert.equal(observed?.recursiveTruncated, false);
    entries = [...entries, entry(currentDir, 'overflow.txt')];
    await act(() => observed!.refresh());
    assert.equal(observed?.recursiveTruncated, true);
    assert.equal(observed?.entries.length, MAX_RECURSIVE_ENTRIES);
    assert.equal((bulkCalls[1][0] as string[]).length, MAX_RECURSIVE_ENTRIES);
  });

  it('clears the flag below the cap and when the last location is removed', async () => {
    entries = Array.from({ length: MAX_DIRECTORY_ENTRIES + 1 }, (_, i) =>
      entry(currentDir, `f${i}.txt`)
    );
    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.flatTruncated, true));
    assert.equal(observed?.entries.length, MAX_DIRECTORY_ENTRIES);
    assert.equal((depthCalls[0][1] as string[]).length, MAX_DIRECTORY_ENTRIES);
    // Navigate to a directory with fewer entries than the cap.
    entries = [entry(currentDir, 'only.txt')];
    await observed?.refresh();
    await waitFor(() => assert.equal(observed?.entries.length, 1));
    assert.equal(observed?.flatTruncated, false);
    // Losing the last location (`currentDirectoryPath` → '') resets it too.
    entries = Array.from({ length: MAX_DIRECTORY_ENTRIES + 1 }, (_, i) =>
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
  it('rechecks a cached large listing when a watcher only reports the new name', async () => {
    const old = entry(currentDir, '02.txt');
    const target = entry(currentDir, 'renamed.txt');
    entries = [old, target, ...Array.from({ length: 510 }, (_, i) => entry(currentDir, 'other-' + i))];
    depthSidecars = { [old.name]: { tags: ['approved'] } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.tagsByName.get(old.path), ['approved']));

    issues = [ownership(currentDir)];
    depthSidecars = { [target.name]: { tags: ['existing'] } };
    let resume!: (rows: DirEntry[]) => void;
    listDirectoryImpl = () => new Promise<DirEntry[]>((resolve) => { resume = resolve; });
    act(() => dirChangedListeners[0]({ rootPath: currentDir, paths: [target.name] }));
    await waitFor(() => assert.deepEqual(observed?.sidecarIssues, issues));
    assert.deepEqual(changedNames, [[target.name]]);
    assert.equal(previews.length, 2, 'an issue forces a complete projection');
    assert.equal(observed?.loading, true);
    assert.equal(observed?.tagsByName.has(old.path), false, 'hide the old approval even during a slow scan');
    listDirectoryImpl = async () => entries;
    await act(async () => resume(entries));
    assert.equal(observed?.tagsByName.has(old.path), false);
    assert.deepEqual(observed?.tagsByName.get(target.path), ['existing']);
    act(() => observed!.applySidecarUpdates([{ path: old.path, meta: { tags: ['approved'] } }]));
    assert.equal(observed?.tagsByName.has(old.path), false, 'a delayed reply cannot reapply old tags');

    issues = [];
    depthSidecars = { [target.name]: { tags: ['existing', 'approved'] } };
    await act(async () => observed!.refresh());
    assert.deepEqual(observed?.sidecarIssues, []);
    assert.equal(observed?.tagsByName.has(old.path), false);
    assert.deepEqual(observed?.tagsByName.get(target.path), ['existing', 'approved']);
  });

  it('preserves independent metadata at the new spelling of a case-only rename', async () => {
    const target = entry(currentDir, '02.TXT');
    entries = [target];
    const issue = ownership(currentDir);
    assert.ok(issue.kind === 'ownership');
    issues = [{ ...issue, targetName: target.name }];
    depthSidecars = { [target.name]: { tags: ['existing'] } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.sidecarIssues, issues));
    assert.deepEqual(observed?.tagsByName.get(target.path), ['existing']);
  });

  it('keeps only the affected recursive path on hold after an in-flight save', async () => {
    depth = 2;
    const parent = currentDir + '\\one';
    const old = entry(parent, '02.txt');
    const peer = entry(currentDir + '\\two', old.name);
    entries = [old, entry(parent, 'renamed.txt'), peer];
    issues = [ownership(parent)];
    bulkSidecars = { [peer.path]: { tags: ['peer'] } };
    renderProvider();
    await waitFor(() => assert.deepEqual(observed?.sidecarIssues, issues));
    act(() => observed!.applySidecarUpdates([
      { path: old.path, meta: { tags: ['approved'], description: 'original' } },
      { path: peer.path, meta: { description: 'keep' } },
    ]));
    assert.equal(observed?.tagsByName.has(old.path), false);
    assert.equal(observed?.descByName.has(old.path), false);
    assert.deepEqual(observed?.tagsByName.get(peer.path), ['peer']);
    assert.equal(observed?.descByName.get(peer.path), 'keep');
  });

  it('drops a stale patch acknowledged while an ownership check is in flight', async () => {
    const old = entry(currentDir, '02.txt');
    entries = [old, entry(currentDir, 'renamed.txt')];
    let finish!: (result: SidecarReadResult) => void;
    readSidecarsDetailedImpl = () => new Promise((resolve) => { finish = resolve; });
    renderProvider();
    await waitFor(() => assert.ok(finish));
    act(() => observed!.applySidecarUpdates([{ path: old.path, meta: { tags: ['approved'] } }]));
    issues = [ownership(currentDir)];
    await act(async () => finish({ sidecars: {}, issues }));
    assert.deepEqual(observed?.sidecarIssues, issues);
    assert.equal(observed?.tagsByName.has(old.path), false);
  });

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
      observed!.applySidecarUpdates([{ path: a.path, meta: { tags: ['new'] } }]);
      observed!.applySidecarUpdates([{ path: a.path, meta: { description: 'saved' } }]);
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

  it('hides the old rows while navigating but keeps them during an in-place refresh', async () => {
    const first = entry(currentDir, 'first.txt');
    entries = [first];
    depthSidecars = { 'first.txt': { tags: ['keep'] } };
    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.tagsByName.get(first.path)?.[0], 'keep'));
    let release!: (list: DirEntry[]) => void;
    listDirectoryImpl = () => new Promise((resolve) => { release = resolve; });
    let pending!: Promise<void>;
    act(() => { pending = observed!.refresh(); });
    await waitFor(() => assert.ok(release));
    assert.deepEqual(observed?.entries, [first]);
    release([first]);
    await act(() => pending);
    currentDir = 'C:\\second';
    const second = entry(currentDir, 'second.txt');
    const previous = release;
    view.rerender(<Provider><Probe /></Provider>);
    assert.ok(observed?.loading);
    assert.deepEqual(observed?.entries, []);
    assert.equal(observed?.tagsByName.size, 0);
    await waitFor(() => assert.notEqual(release, previous));
    release([second]);
    await waitFor(() => assert.deepEqual(observed?.entries, [second]));
  });

  it('forces recursive scans on manual refresh, relevant changes and unnamed events', async () => {
    depth = 2;
    entries = [entry(currentDir, 'a.txt')];
    renderProvider();
    await waitFor(() => assert.equal(recursiveCalls.length, 1));
    const options = { maxDepth: 2, showHiddenFiles: false };
    assert.deepEqual(recursiveCalls[0], [currentDir, { ...options, force: false }]);
    await act(() => observed!.refresh());
    assert.deepEqual(recursiveCalls[1], [currentDir, { ...options, force: true }]);
    for (const paths of [['sub/new.txt'], [''], []]) {
      const count = recursiveCalls.length;
      act(() => { dirChangedListeners[0]({ rootPath: currentDir, paths }); });
      await waitFor(() => assert.equal(recursiveCalls.length, count + 1));
      assert.deepEqual(recursiveCalls[count], [currentDir, { ...options, force: true }]);
    }
  });

  it('ignores changes below the visible depth but observes a direct folder mtime change', async () => {
    renderProvider();
    await waitFor(() => assert.equal(depthCalls.length, 1));
    act(() => { dirChangedListeners[0]({ rootPath: currentDir, paths: ['a/b/c.txt'] }); });
    await new Promise((resolve) => setTimeout(resolve, 420));
    assert.equal(depthCalls.length, 1);
    act(() => { dirChangedListeners[0]({ rootPath: currentDir, paths: ['a/b.txt'] }); });
    await waitFor(() => assert.equal(depthCalls.length, 2));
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

  it('patches a watcher burst without refreshing untouched entries or tags', async () => {
    const a = entry(currentDir, 'a.txt');
    const b = entry(currentDir, 'b.txt');
    entries = [a, b];
    depthSidecars = { 'a.txt': { tags: ['a'] }, 'b.txt': { tags: ['b'] } };
    renderProvider();
    await waitFor(() => assert.equal(observed?.loading, false));
    const untouched = observed!.entries[0];
    const c = entry(currentDir, 'c.txt');
    entries = [a, c];
    depthSidecars = { 'c.txt': { tags: ['c'] } };
    act(() => dirChangedListeners[0]({ rootPath: currentDir, paths: ['b.txt', 'c.txt', 'c.txt'] }));
    await waitFor(() => assert.equal(observed?.entries[1]?.name, 'c.txt'));
    assert.deepEqual(changedNames, [['b.txt', 'c.txt']]);
    assert.equal(previews.length, 1);
    assert.equal(observed?.entries[0], untouched);
    assert.deepEqual(depthCalls[1], [currentDir, ['c.txt']]);
    assert.deepEqual(observed?.tagsByName.get(a.path), ['a']);
    assert.deepEqual(observed?.tagsByName.get(c.path), ['c']);
    assert.equal(observed?.tagsByName.has(b.path), false);
    act(() => dirChangedListeners[0]({ rootPath: currentDir, paths: [''] }));
    await waitFor(() => assert.equal(previews.length, 2));
    assert.equal(previews[1], undefined, 'never replace an existing screen with a preview');
    assert.equal(changedNames.length, 1);
  });

  it('finishes a slow listing before rechecking changes that arrived during it', async () => {
    let release!: (items: DirEntry[]) => void;
    let calls = 0;
    listDirectoryImpl = () => ++calls === 1
      ? new Promise((resolve) => { release = resolve; })
      : Promise.resolve([entry(currentDir, 'updated.txt')]);
    renderProvider();
    await waitFor(() => assert.equal(calls, 1));
    await act(async () => {
      for (const listener of dirChangedListeners) {
        listener({ rootPath: currentDir, paths: [''] });
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    assert.equal(calls, 1);
    await act(async () => release([entry(currentDir, 'initial.txt')]));
    assert.equal(observed?.entries[0]?.name, 'initial.txt');
    await waitFor(() => assert.equal(observed?.entries[0]?.name, 'updated.txt'));
    assert.equal(calls, 2);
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

  it('reveals a file in a temporary list without changing the saved folder view', async () => {
    const target = entry(currentDir, 'note.txt');
    entries = [target];
    const view = renderProvider();
    await waitFor(() => assert.equal(observed?.entries[0]?.path, target.path));
    const navigate = (next: CurrentLocationContextValue['reveal']) => {
      reveal = next;
      view.rerender(<Provider><Probe /></Provider>);
    };
    const savedGallery = { dirPath: currentDir, patch: { perspective: 'gallery' } };
    act(() => observed!.setViewMode('gallery'));
    assert.equal(observed?.viewMode, 'gallery');
    navigate({ path: target.path });
    assert.equal(observed?.viewMode, 'list');
    assert.deepEqual(metaWrites, [savedGallery]);

    // Explicitly picking a perspective dismisses only the current request.
    act(() => observed!.setViewMode('gallery'));
    navigate(reveal);
    assert.equal(observed?.viewMode, 'gallery');
    navigate({ path: target.path });
    assert.equal(observed?.viewMode, 'list', 'same file, fresh reveal');
    navigate(undefined);
    assert.equal(observed?.viewMode, 'gallery', 'leaving reveal restores the saved view');
    assert.deepEqual(metaWrites, [savedGallery, savedGallery]);

    act(() => observed!.setViewMode('grid'));
    navigate({ path: target.path });
    assert.equal(observed?.viewMode, 'grid', 'a grid can already reveal non-media');
    assert.deepEqual(metaWrites[2], { dirPath: currentDir, patch: { perspective: 'grid' } });
    assert.equal(metaWrites.length, 3);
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
