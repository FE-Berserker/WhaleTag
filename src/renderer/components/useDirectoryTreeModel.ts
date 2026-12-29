import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type Reducer,
} from 'react';

import type { DirEntry } from '../../shared/ipc-types';
import { expandTree, type TreeNames } from '../../shared/directory-stream';
import { createChangeCoalescer } from '-/domain/change-coalescer';
import { useDirectoryTreeRefresh } from '-/hooks/DirectoryTreeRefreshContextProvider';
import { waitForAllowedRoots } from '-/services/allowed-roots';
import { errorMessage } from '-/services/errors';
import { ipcApi } from '-/services/ipc-api';
import { isSameOrDescendant, joinPath, parentDir } from '-/services/path-util';
import {
  changedParentsToReload,
  foldDirKey,
  findListedDir,
  findLoadedDirKey,
  listingHasDir,
  normPath,
  relocatedPath,
} from './directory-tree-refresh';

/**
 * Headless state + loading for the lazy directory tree (docs/10): which
 * folders are expanded, their cached listings, and everything that keeps
 * those listings in step with the main file list. DirectoryTree.tsx only
 * renders what this hook hands out.
 *
 * Three sources keep the cache fresh, all funneling into `load(…, force)`:
 *
 *  - explicit requests — `refreshTree(path)` from IOActions after the user
 *    creates/renames/moves/deletes something (immediate, no watcher delay);
 *  - fs.watch events (docs/04 §10) — coalesced with a 300 ms debounce and a
 *    1 s max-wait, re-reading only the loaded PARENT folders of changed paths;
 *  - navigation — the ancestor chain of the current directory is always
 *    expanded, and a parent whose cached listing no longer contains the next
 *    segment is re-read (once per navigation target).
 *
 * Every listing request carries a token; when a newer request for the same
 * folder exists, the older response is discarded, so a slow pre-change
 * listing can never overwrite a fresh one.
 */

/** Quiet period after the last watcher event before the tree reloads. */
const TREE_WATCH_DEBOUNCE_MS = 300;
/** Longest a continuous stream of watcher events may delay that reload. */
const TREE_WATCH_MAX_WAIT_MS = 1000;
/** Test-only override of the quiet period, so real-timer tests need not wait it out. */
let treeWatchDebounceMs = TREE_WATCH_DEBOUNCE_MS;

/** Test hook: shrink the watcher debounce; callers own restoring it. */
export function _setTreeWatchDebounceForTest(ms: number): void {
  treeWatchDebounceMs = ms;
}

export interface DirectoryTreeState {
  expanded: Set<string>;
  childrenByPath: Map<string, DirEntry[]>;
  childrenError: Map<string, string>;
  loading: Set<string>;
}

export type DirectoryTreeAction =
  | { type: 'reset'; rootPath: string | null }
  | { type: 'load-start'; path: string }
  | { type: 'load-success'; path: string; children: DirEntry[] }
  | { type: 'load-error'; path: string; message: string }
  | { type: 'expand'; paths: string[] }
  | { type: 'collapse'; path: string }
  | { type: 'relocate'; from: string; to: string };

function createEmptyState(): DirectoryTreeState {
  return {
    expanded: new Set(),
    childrenByPath: new Map(),
    childrenError: new Map(),
    loading: new Set(),
  };
}

/** Directories first, then by name — the order the main process lists too. */
function sortTreeChildren(entries: readonly DirEntry[]): DirEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function without(keys: Set<string>, key: string): Set<string> {
  const next = new Set(keys);
  next.delete(key);
  return next;
}

function withoutKey<V>(map: ReadonlyMap<string, V>, key: string): Map<string, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

/**
 * Sub-folders of a folder's PREVIOUS listing that the new listing no longer
 * contains — they were deleted, renamed or moved away, so everything the tree
 * cached below them (their own listings, expansion state) is dead.
 */
export function vanishedSubfolders(
  previous: readonly DirEntry[] | undefined,
  next: readonly DirEntry[]
): string[] {
  if (!previous) return [];
  return previous
    .filter(
      (k) =>
        k.isDirectory &&
        !next.some((c) => c.isDirectory && c.path === k.path)
    )
    .map((k) => k.path);
}

/**
 * Failed folders below `dirPath` that its fresh `children` no longer reach:
 * neither listed directly nor below any folder that is. Such a key renders no
 * row (rows come from the parent's listing) — it is the residue of a folder
 * the list was standing in when it was deleted or renamed elsewhere — but it
 * would otherwise sit in every "retry what failed" pass for as long as the
 * tree lives, failing each time.
 */
export function orphanedLoadErrors(
  errorKeys: Iterable<string>,
  dirPath: string,
  children: readonly DirEntry[]
): string[] {
  const folders = children.filter((k) => k.isDirectory);
  const orphaned: string[] = [];
  for (const key of errorKeys) {
    if (!isSameOrDescendant(dirPath, key)) continue;
    if (folders.some((f) => isSameOrDescendant(f.path, key))) continue;
    orphaned.push(key);
  }
  return orphaned;
}

/** The state without everything at or below any of `prefixes`. */
function pruneState(
  state: DirectoryTreeState,
  prefixes: readonly string[]
): DirectoryTreeState {
  if (prefixes.length === 0) return state;
  const live = (key: string): boolean =>
    !prefixes.some((prefix) => isSameOrDescendant(prefix, key));
  const liveEntries = <V>(map: ReadonlyMap<string, V>): Map<string, V> =>
    new Map([...map].filter(([key]) => live(key)));
  return {
    expanded: new Set([...state.expanded].filter(live)),
    childrenByPath: liveEntries(state.childrenByPath),
    childrenError: liveEntries(state.childrenError),
    loading: new Set([...state.loading].filter(live)),
  };
}

interface ListingRequests {
  /** Folders whose listing is cached or in flight — never requested twice. */
  requested: Set<string>;
  /** Refreshes held until the branch is actually on screen. */
  deferred: Set<string>;
  /** Monotonic request counter. */
  seq: number;
  /** Per folder: token of the newest listing request still owed a response. */
  latest: Map<string, number>;
}

function createListingRequests(): ListingRequests {
  return { requested: new Set(), deferred: new Set(), seq: 0, latest: new Map() };
}

/**
 * Forget every request for `prefixes` and the folders below them: a response
 * that arrives afterwards is discarded instead of overwriting live data.
 */
function retireRequests(
  requests: ListingRequests,
  prefixes: readonly string[]
): void {
  if (prefixes.length === 0) return;
  for (const key of new Set([
    ...requests.requested,
    ...requests.deferred,
    ...requests.latest.keys(),
  ])) {
    if (prefixes.some((prefix) => isSameOrDescendant(prefix, key))) {
      requests.requested.delete(key);
      requests.deferred.delete(key);
      requests.latest.delete(key);
    }
  }
}

function splitRelocated(
  keys: Iterable<string>,
  from: string,
  to: string
): { kept: string[]; moved: Array<[string, string]> } {
  const kept: string[] = [];
  const moved: Array<[string, string]> = [];
  for (const key of keys) {
    const next = relocatedPath(key, from, to);
    if (next === null) kept.push(key);
    else moved.push([key, next]);
  }
  return { kept, moved };
}

export const directoryTreeReducer: Reducer<
  DirectoryTreeState,
  DirectoryTreeAction
> = (state, action) => {
  switch (action.type) {
    case 'reset':
      return {
        expanded: new Set(action.rootPath ? [action.rootPath] : []),
        childrenByPath: new Map(),
        childrenError: new Map(),
        loading: new Set(),
      };
    case 'load-start': {
      if (state.loading.has(action.path)) return state;
      return { ...state, loading: new Set(state.loading).add(action.path) };
    }
    case 'load-success': {
      const children = sortTreeChildren(action.children);
      const vanished = vanishedSubfolders(
        state.childrenByPath.get(action.path),
        children
      );
      // A failed sub-folder the fresh listing no longer reaches goes with
      // the vanished subtree (see `orphanedLoadErrors`).
      const orphaned = orphanedLoadErrors(
        state.childrenError.keys(),
        action.path,
        children
      );
      let childrenError = withoutKey(state.childrenError, action.path);
      if (orphaned.length > 0) {
        childrenError = new Map(
          [...childrenError].filter(([key]) => !orphaned.includes(key))
        );
      }
      return pruneState(
        {
          ...state,
          childrenByPath: new Map(state.childrenByPath).set(
            action.path,
            children
          ),
          childrenError,
          loading: without(state.loading, action.path),
        },
        vanished
      );
    }
    case 'load-error':
      // Keep the last good listing: a transient failure must not blank out
      // an expanded folder. The error row offers an explicit retry.
      return {
        ...state,
        childrenError: new Map(state.childrenError).set(
          action.path,
          action.message
        ),
        loading: without(state.loading, action.path),
      };
    case 'expand': {
      const missing = action.paths.filter((p) => !state.expanded.has(p));
      if (missing.length === 0) return state;
      return {
        ...state,
        expanded: new Set([...state.expanded, ...missing]),
      };
    }
    case 'collapse':
      if (!state.expanded.has(action.path)) return state;
      return { ...state, expanded: without(state.expanded, action.path) };
    case 'relocate': {
      const { from, to } = action;
      const expanded = splitRelocated(state.expanded, from, to);
      const children = splitRelocated(state.childrenByPath.keys(), from, to);
      const errors = splitRelocated(state.childrenError.keys(), from, to);
      const loading = splitRelocated(state.loading, from, to);
      if (
        expanded.moved.length +
          children.moved.length +
          errors.moved.length +
          loading.moved.length ===
        0
      ) {
        return state;
      }
      // Expansion state follows the folder to its new path; cached listings
      // below the old one are dropped (their entry paths died with the old
      // name) and re-read by the caller.
      return {
        expanded: new Set([
          ...expanded.kept,
          ...expanded.moved.map(([, next]) => next),
        ]),
        childrenByPath: new Map(
          children.kept.map((key) => [
            key,
            state.childrenByPath.get(key) as DirEntry[],
          ])
        ),
        childrenError: new Map(
          errors.kept.map((key) => [
            key,
            state.childrenError.get(key) as string,
          ])
        ),
        loading: new Set(loading.kept),
      };
    }
  }
};

interface RevealStep {
  /** Node path exactly as the tree renders this folder. */
  dir: string;
  /** Its cached listing, when already loaded. */
  listing: DirEntry[] | undefined;
}

/**
 * The folders from `root` down to `target`. Each path is spelled the way its
 * parent's cached listing spells it, so it equals the rendered node's path
 * even when `target` arrived with another separator style or case. `[root]`
 * when `target` lies outside the root.
 */
function revealChain(
  root: string,
  target: string,
  childrenByPath: ReadonlyMap<string, DirEntry[]>
): RevealStep[] {
  if (!isSameOrDescendant(root, target)) {
    return [{ dir: root, listing: childrenByPath.get(root) }];
  }
  const rel = normPath(target)
    .slice(normPath(root).length)
    .replace(/^\/+/, '');
  const steps: RevealStep[] = [];
  let dir = root;
  for (const seg of ['', ...rel.split('/').filter(Boolean)]) {
    if (seg !== '') {
      const parent = steps[steps.length - 1];
      const listed = parent
        ? findListedDir(parent.listing, joinPath(dir, seg))
        : undefined;
      dir = listed ? listed.path : joinPath(dir, seg);
    }
    steps.push({
      dir,
      listing: childrenByPath.get(
        findLoadedDirKey(childrenByPath.keys(), dir) ?? dir
      ),
    });
  }
  return steps;
}

/** The cache key `dirPath` is known under, or undefined when the tree never touched it. */
function findKnownDirKey(
  state: DirectoryTreeState,
  dirPath: string
): string | undefined {
  const loaded = findLoadedDirKey(state.childrenByPath.keys(), dirPath);
  if (loaded !== undefined) return loaded;
  return findLoadedDirKey(
    [...state.childrenError.keys(), ...state.loading],
    dirPath
  );
}

/** True when the cached listing of `key`'s parent still contains that folder. */
function isListedByCachedParent(
  state: DirectoryTreeState,
  key: string
): boolean {
  const parentKey = findLoadedDirKey(state.childrenByPath.keys(), parentDir(key));
  if (parentKey === undefined) return false;
  return listingHasDir(state.childrenByPath.get(parentKey) ?? [], key);
}

export interface DirectoryTreeModelOptions {
  /** Keep expansion and scroll state while the tree is hidden or the list loads. */
  paused?: boolean;
  /** Identity of the active location — a change resets the whole cache. */
  locationId?: string;
  /** Root folder of the tree (the location's path). */
  rootPath?: string;
  /** Folder the main file list is showing; the tree keeps it revealed. */
  currentDirectoryPath?: string;
}

export interface DirectoryTreeModel {
  expanded: Set<string>;
  childrenByPath: Map<string, DirEntry[]>;
  childrenError: Map<string, string>;
  loading: Set<string>;
  /** Expand (lazy-loading on first expand) or collapse a folder. */
  toggle: (dirPath: string) => void;
  /** Lazy-load a folder unless its listing is cached or already in flight. */
  loadChildren: (dirPath: string) => void;
  /**
   * Re-read a folder the tree already knows (looked up separator/case
   * tolerant). Unknown folders are skipped: they load lazily on expand.
   */
  reloadChildren: (dirPath: string) => void;
  /** Refresh visible branches and invalidate collapsed ones. */
  reloadAll: () => void;
  /**
   * A folder was renamed: its expansion state follows the new path, the
   * cache below the old one is dropped and re-read where still expanded.
   */
  relocate: (from: string, to: string) => void;
}

export function useDirectoryTreeModel(
  options: DirectoryTreeModelOptions
): DirectoryTreeModel {
  const { locationId, rootPath, currentDirectoryPath, paused = false } = options;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const [state, dispatch] = useReducer(
    directoryTreeReducer,
    undefined,
    createEmptyState
  );
  // Latest state for event handlers and callbacks (no stale closures).
  const stateRef = useRef(state);
  stateRef.current = state;

  /** Listing requests served / in flight — dedupe + stale-response discarding. */
  const requestsRef = useRef<ListingRequests>(createListingRequests());
  /** Parents already re-validated for the current navigation target. */
  const validatedRef = useRef<{ target: string; parents: Set<string> }>({
    target: '',
    parents: new Set(),
  });
  const { registerRefreshTree, unregisterRefreshTree } =
    useDirectoryTreeRefresh();

  // A descendant can still be expanded behind a collapsed ancestor.
  const exposed = useCallback((dir: string) => {
    if (!rootPath || !isSameOrDescendant(rootPath, dir)) return false;
    const expanded = stateRef.current.expanded;
    let cursor = dir;
    while (foldDirKey(cursor) !== foldDirKey(rootPath)) {
      if (!expanded.has(cursor)) return false;
      const parent = parentDir(cursor);
      if (!parent || parent === cursor) return false;
      cursor = parent;
    }
    return expanded.has(rootPath);
  }, [rootPath]);

  const load = useCallback(
    async (dirPath: string, opts?: { force?: boolean }): Promise<void> => {
      const requests = requestsRef.current;
      if (opts?.force) requests.requested.delete(dirPath);
      if (requests.requested.has(dirPath)) return;
      if (pausedRef.current || (opts?.force && !exposed(dirPath))) {
        requests.latest.delete(dirPath);
        requests.deferred.add(dirPath);
        return;
      }
      requests.deferred.delete(dirPath);
      requests.requested.add(dirPath);
      const token = ++requests.seq;
      requests.latest.set(dirPath, token);
      // A newer request (or a reset / relocate) for this folder supersedes us.
      const isLatest = (): boolean => requests.latest.get(dirPath) === token;
      dispatch({ type: 'load-start', path: dirPath });
      try {
        await waitForAllowedRoots();
        if (!isLatest()) return;
        const snapshot = await ipcApi.directorySnapshot(dirPath, { tree: true });
        if (!isLatest()) return;
        const entries = expandTree(JSON.parse(snapshot) as TreeNames | DirEntry[]);
        // Sub-folders missing from the fresh listing take their cached
        // subtree — and any request still in flight for it — with them.
        retireRequests(
          requestsRef.current,
          vanishedSubfolders(
            stateRef.current.childrenByPath.get(dirPath),
            entries
          )
        );
        dispatch({ type: 'load-success', path: dirPath, children: entries });
      } catch (e) {
        if (!isLatest()) return;
        dispatch({ type: 'load-error', path: dirPath, message: errorMessage(e) });
      }
    },
    [exposed]
  );

  const loadChildren = useCallback(
    (dirPath: string): void => {
      void load(dirPath);
    },
    [load]
  );

  const reloadChildren = useCallback(
    (dirPath: string): void => {
      const key = findKnownDirKey(stateRef.current, dirPath);
      if (key === undefined) return;
      void load(key, { force: true });
    },
    [load]
  );

  const reloadAll = useCallback((): void => {
    const s = stateRef.current;
    const loaded = new Set([...s.childrenByPath.keys(), ...s.loading]);
    for (const key of loaded) void load(key, { force: true });
    // A failed folder is retried only while it is on screen: the root always,
    // anything else while its parent's cached listing still shows it. One
    // that vanished renders no row, so a retry could only fail again on every
    // refresh (it is dropped for good by `orphanedLoadErrors` once the
    // parent's own re-read lands).
    for (const key of s.childrenError.keys()) {
      if (loaded.has(key)) continue;
      if (normPath(key) !== normPath(rootPath ?? '') && !isListedByCachedParent(s, key)) {
        continue;
      }
      void load(key, { force: true });
    }
  }, [load, rootPath]);

  const toggle = useCallback(
    (dirPath: string): void => {
      if (stateRef.current.expanded.has(dirPath)) {
        dispatch({ type: 'collapse', path: dirPath });
        return;
      }
      dispatch({ type: 'expand', paths: [dirPath] });
      void load(dirPath);
    },
    [load]
  );

  const relocate = useCallback(
    (from: string, to: string): void => {
      const s = stateRef.current;
      const underFrom = (keys: Iterable<string>): string[] => {
        const out: string[] = [];
        for (const key of keys) {
          if (relocatedPath(key, from, to) !== null) out.push(key);
        }
        return out;
      };
      const stale = underFrom([
        ...s.childrenByPath.keys(),
        ...s.childrenError.keys(),
        ...s.loading,
        ...requestsRef.current.latest.keys(),
      ]);
      const nextExpanded = new Set(
        [...s.expanded].map((p) => relocatedPath(p, from, to) ?? p)
      );
      // Responses for the old prefix would describe a folder that no longer
      // exists: retire every request below the old name before one can land.
      retireRequests(requestsRef.current, [from]);
      dispatch({ type: 'relocate', from, to });
      // Re-read what is still on screen under the new name.
      for (const key of stale) {
        const next = relocatedPath(key, from, to);
        if (next !== null && nextExpanded.has(next)) void load(next);
      }
    },
    [load]
  );

  // Location switched: drop everything, start from the new root. The request
  // table is cleared IN PLACE so listings still in flight for the previous
  // location see themselves superseded and are discarded when they land.
  useEffect(() => {
    requestsRef.current.requested.clear();
    requestsRef.current.latest.clear();
    requestsRef.current.deferred.clear();
    validatedRef.current = { target: '', parents: new Set() };
    dispatch({ type: 'reset', rootPath: rootPath ?? null });
    if (rootPath) void load(rootPath);
  }, [locationId, rootPath, load]);

  useEffect(() => {
    if (paused) return;
    for (const dir of requestsRef.current.deferred) {
      if (exposed(dir)) void load(dir);
    }
  }, [paused, state.expanded, exposed, load]);

  // Keep the current directory revealed, and notice when a parent's cached
  // listing no longer contains the folder we are standing in.
  useEffect(() => {
    if (paused || !rootPath || !currentDirectoryPath) return;
    const steps = revealChain(
      rootPath,
      currentDirectoryPath,
      stateRef.current.childrenByPath
    );
    dispatch({
      type: 'expand',
      paths: steps.map((step) => step.dir),
    });
    const validated = validatedRef.current;
    if (validated.target !== currentDirectoryPath) {
      validated.target = currentDirectoryPath;
      validated.parents.clear();
    }
    for (let i = 0; i < steps.length; i += 1) {
      const { dir, listing } = steps[i];
      void load(dir);
      const child = i + 1 < steps.length ? steps[i + 1].dir : undefined;
      if (child === undefined || listing === undefined) continue;
      if (listingHasDir(listing, child)) continue;
      // A re-read of this parent is already on its way — the action that
      // created or renamed the folder, the watcher, or the list's own
      // refresh asked for one in the same breath. Its result re-runs this
      // effect, which re-checks the listing then (and falls through to the
      // one-shot re-read below if that listing predates the folder).
      if (stateRef.current.loading.has(dir)) continue;
      // Loaded, yet the folder is missing: the listing predates whatever
      // created/moved it. Re-read once per navigation target — if it is
      // really gone we must not loop on a folder that does not exist.
      if (validated.parents.has(dir)) continue;
      validated.parents.add(dir);
      void load(dir, { force: true });
    }
  }, [rootPath, currentDirectoryPath, load, state.childrenByPath, paused]);

  // External changes (docs/04 §10): reload the loaded parents of changed paths.
  useEffect(() => {
    if (!rootPath) return undefined;
    const changed = new Set<string>();
    let overflow = false;
    const coalescer = createChangeCoalescer(
      () => {
        const s = stateRef.current;
        const loaded = new Set([
          ...s.childrenByPath.keys(),
          ...s.childrenError.keys(),
          ...s.loading,
        ]);
        const parents = changedParentsToReload([...changed], loaded, overflow);
        changed.clear();
        overflow = false;
        for (const parent of parents) void load(parent, { force: true });
      },
      {
        debounceMs: treeWatchDebounceMs,
        maxWaitMs: TREE_WATCH_MAX_WAIT_MS,
        setTimer: (fn, ms) => window.setTimeout(fn, ms),
        clearTimer: (handle) => window.clearTimeout(handle),
      }
    );
    const off = ipcApi.onDirChanged((ev) => {
      if (!isSameOrDescendant(ev.rootPath, rootPath)) return;
      // `[]` = watcher buffer overflow, `''` = kernel dropped the filename:
      // both mean "anything under the root may have changed".
      if (ev.paths.length === 0 || ev.paths.includes('')) overflow = true;
      for (const rel of ev.paths) {
        if (rel) changed.add(`${ev.rootPath}/${rel}`);
      }
      coalescer.push();
    });
    return () => {
      off();
      coalescer.cancel();
    };
  }, [rootPath, load]);

  // IOActions → tree: `refreshTree(path)` re-reads that folder,
  // `refreshTree()` refreshes expanded branches and marks the rest stale.
  useEffect(() => {
    registerRefreshTree((dirPath) => {
      if (dirPath === undefined) reloadAll();
      else reloadChildren(dirPath);
    });
    return () => unregisterRefreshTree();
  }, [registerRefreshTree, unregisterRefreshTree, reloadAll, reloadChildren]);

  return useMemo(
    () => ({
      expanded: state.expanded,
      childrenByPath: state.childrenByPath,
      childrenError: state.childrenError,
      loading: state.loading,
      toggle,
      loadChildren,
      reloadChildren,
      reloadAll,
      relocate,
    }),
    [
      state,
      toggle,
      loadChildren,
      reloadChildren,
      reloadAll,
      relocate,
    ]
  );
}
