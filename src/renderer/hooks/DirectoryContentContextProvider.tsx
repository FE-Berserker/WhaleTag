import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useSelector } from 'react-redux';

import type { DirEntry, SidecarIssue } from '../../shared/ipc-types';
import {
  META_DIR,
  isListedEntryName,
  mergeSidecarPatch,
  migrateViewMode,
  type ViewMode,
  type SidecarMeta,
} from '../../shared/whale-meta';
import { compareNames } from '../../shared/name-collator';
import { useTranslation } from 'react-i18next';
import { notifyApp } from '-/services/app-notice';
import { extractTags } from '-/services/tags';
import { geoPointFromTags } from '../domain/geo-tag';
import { createChangeCoalescer } from '../domain/change-coalescer';
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_RECURSIVE_ENTRIES,
  filterRecursiveEntries,
} from '../domain/recursive-entries';
import type { RootState } from '-/reducers';
import { ipcApi } from '-/services/ipc-api';
import { waitForAllowedRoots } from '-/services/allowed-roots';
import { isSameOrDescendant } from '-/services/path-util';
import { isReadOnlyRefusal } from '-/services/errors';
import { useCurrentLocationContext } from './CurrentLocationContextProvider';

export type SortKey = 'name' | 'size' | 'modified' | 'extension';
export type SortDir = 'asc' | 'desc';
export interface SortState {
  key: SortKey;
  dir: SortDir;
}

/** Data slice: changes only on a rescan (entries / sidecars). Consumers that
 *  read only this (entry / tag readers) are insulated from UI churn. (L11) */
export interface DirectoryContentMetaValue {
  /** Sorted, display-ready file entries for the current directory (or recursive scan). */
  entries: DirEntry[];
  /** Directory entries for the current directory (or recursive scan). R3: split from
   *  `entries` so depth>1 flat views don't show subdirectory rows. */
  dirs: DirEntry[];
  // H.24 R1/R2/R3: path-keyed projections so the same name in two subdirs
  // (depth > 1) keeps its own tags / description / GPS without clobbering.
  tagsByName: Map<string, string[]>;
  descByName: Map<string, string>;
  geoByName: Map<string, { lat: number; lng: number } | null>;
  /** True when the last recursive scan was truncated by `MAX_RECURSIVE_ENTRIES`. */
  recursiveTruncated: boolean;
  /** True when the last flat listing hit `MAX_DIRECTORY_ENTRIES` and may be
   *  a sample of a larger directory. Optional for the same reason as
   *  `sidecarIssues`: lightweight context stubs stay source-compatible. */
  flatTruncated?: boolean;
  /** Corrupt/unreadable wsd.json files from the latest load. Optional only so
   * existing lightweight context stubs remain source-compatible. */
  sidecarIssues?: SidecarIssue[];
}

/** UI / control slice: changes on loading lifecycle + user actions (sort /
 *  view / size), independent of the data slice. */
export interface DirectoryUIValue {
  loading: boolean;
  error: string | null;
  sort: SortState;
  setSort: (sort: SortState) => void;
  refresh: () => Promise<void>;
  /** Merge successful sidecar writes without re-listing the current tree. */
  applySidecarUpdates: (
    updates: readonly { path: string; meta: SidecarMeta }[]
  ) => void;
  /** Effective view for the current folder (its wsm.json override ?? global default). */
  viewMode: ViewMode;
  /** Effective grid cell edge (px) for the current folder (override ?? global default). */
  entrySize: number;
  /** Persist this folder's view to its `.whale/wsm.json` and apply immediately. */
  setViewMode: (mode: ViewMode) => void;
  /** Persist this folder's grid cell size (debounced) and apply immediately. */
  setEntrySize: (px: number) => void;
}

/** Combined shape (the legacy single-context value). For consumers that read
 *  from BOTH slices via useDirectoryContentContext. */
export type DirectoryContentContextValue = DirectoryContentMetaValue &
  DirectoryUIValue;

// Two contexts so single-slice consumers skip re-render when the other slice
// changes (L11). Exported for component tests to stub without standing up the
// real provider (which depends on Redux + ipcApi).
export const DirectoryContentContext =
  createContext<DirectoryContentMetaValue | null>(null);
export const DirectoryUIContext = createContext<DirectoryUIValue | null>(null);

/** Watcher-driven reload of the open directory: quiet period after a change,
 *  and the longest a stream of changes may keep postponing it. */
const LIST_WATCH_DEBOUNCE_MS = 300;
const LIST_WATCH_MAX_WAIT_MS = 1000;

const EMPTY_MAPS = {
  tagsByName: new Map<string, string[]>(),
  descByName: new Map<string, string>(),
  geoByName: new Map<string, { lat: number; lng: number } | null>(),
};

/** Data slice only. Re-renders only on a rescan, not on loading / sort / view. */
export function useDirectoryContent(): DirectoryContentMetaValue {
  const ctx = useContext(DirectoryContentContext);
  if (!ctx) {
    throw new Error(
      'useDirectoryContent must be used within DirectoryContentContextProvider'
    );
  }
  return ctx;
}

/** UI / control slice only. Re-renders only on UI state changes, not on rescan. */
export function useDirectoryUI(): DirectoryUIValue {
  const ctx = useContext(DirectoryUIContext);
  if (!ctx) {
    throw new Error(
      'useDirectoryUI must be used within DirectoryContentContextProvider'
    );
  }
  return ctx;
}

/** Legacy combined hook — reads BOTH slices, so it re-renders on either change
 *  (same as the pre-split single context). Use only when a consumer needs fields
 *  from both (FileList, TagMetaContext); otherwise prefer the slice hooks. */
export function useDirectoryContentContext(): DirectoryContentContextValue {
  return { ...useDirectoryContent(), ...useDirectoryUI() };
}

/** Folders always group before files, then sort by the active key/direction. */
function compareEntries(a: DirEntry, b: DirEntry, sort: SortState): number {
  if (a.isDirectory !== b.isDirectory) {
    return a.isDirectory ? -1 : 1;
  }
  let cmp: number;
  switch (sort.key) {
    case 'size':
      cmp = a.size - b.size;
      break;
    case 'modified':
      cmp = a.modified.localeCompare(b.modified);
      break;
    case 'extension':
      cmp = a.extension.localeCompare(b.extension);
      break;
    case 'name':
    default:
      cmp = compareNames(a.name, b.name);
  }
  return sort.dir === 'asc' ? cmp : -cmp;
}

export function DirectoryContentContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { currentDirectoryPath } = useCurrentLocationContext();
  const { t } = useTranslation();
  // `t` goes through a ref: it feeds only the failure notice, and putting it in
  // `load`'s deps would rebuild `load` on every render (i18n implementations
  // may return a fresh `t` identity), re-running the load effect forever.
  const translateRef = useRef(t);
  translateRef.current = t;
  // Persisting a view preference (.whale/wsm.json) is non-critical — the
  // optimistic state already switched the UI — but a silent failure means the
  // pref reverts on the next visit with no explanation. Log it and tell the
  // user once per mount (a drag/zoom burst must not spam notices).
  // Not a failure: a folder that may only be read (a read-only location, a
  // share this account may only view) refuses the write every time — the view
  // lasts for the session and nothing is logged or shown.
  const folderMetaWriteFailureNotified = useRef(false);
  const reportFolderMetaWriteFailure = useCallback((error: unknown) => {
    if (isReadOnlyRefusal(error)) return;
    console.warn(
      '[DirectoryContent] failed to persist the folder view preference:',
      error
    );
    if (folderMetaWriteFailureNotified.current) return;
    folderMetaWriteFailureNotified.current = true;
    notifyApp(translateRef.current('folderMetaWriteFailed'), 'warning');
  }, []);
  const defaultViewMode = useSelector(
    (s: RootState) => s.settings?.defaultViewMode ?? 'list'
  );
  const defaultEntrySize = useSelector(
    (s: RootState) => s.settings?.defaultEntrySize ?? 160
  );
  const showHiddenFiles = useSelector(
    (s: RootState) => s.settings?.showHiddenFiles ?? false
  );
  // H.24: viewDepth controls the recursion depth for entry collection.
  // `1` = current dir only (today's default, zero behavior change).
  // `2..5` = listDirectoryRecursive with that maxDepth. The value is clamped
  // at the reducer (settings.ts `clampViewDepth`) and debounced below so
  // dragging the slider fires one scan, not five.
  const viewDepth = useSelector(
    (s: RootState) => s.settings?.viewDepth ?? 1
  );
  // H.24 G1: debounce the depth so dragging the global slider 1→5 fires one
  // recursive scan instead of five. The slider stays responsive (it reads
  // `viewDepth` from settings directly); only the expensive `load()` is held
  // back until the value settles for 200ms. `debouncedDepth` is what `load`
  // and its triggering effect actually depend on.
  const [debouncedDepth, setDebouncedDepth] = useState(viewDepth);
  useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedDepth(viewDepth), 200);
    return () => window.clearTimeout(handle);
  }, [viewDepth]);

  const [rawFiles, setRawFiles] = useState<DirEntry[]>([]);
  const [rawDirs, setRawDirs] = useState<DirEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState>({ key: 'name', dir: 'asc' });
  // H.24 R1/R2: sidecarsByPath is the single source of truth keyed by
  // FULL path. Both the depth=1 fast path (`ipcApi.readSidecarsDetailed`)
  // and the depth>1 path (`ipcApi.readSidecardsForPathsDetailed`) feed into
  // this.
  const [sidecarsByPath, setSidecarsByPath] = useState<
    ReadonlyMap<string, SidecarMeta | undefined>
  >(new Map());
  const [recursiveTruncated, setRecursiveTruncated] = useState(false);
  const [flatTruncated, setFlatTruncated] = useState(false);
  const [sidecarIssues, setSidecarIssues] = useState<SidecarIssue[]>([]);
  // Per-folder view overrides from `.whale/wsm.json`; undefined → use the global
  // default. Reloaded on every directory change.
  const [folderView, setFolderView] = useState<ViewMode | undefined>(undefined);
  const [folderEntrySize, setFolderEntrySize] = useState<number | undefined>(
    undefined
  );

  // Monotonic token: a slow load for a previous directory (or an older
  // refresh / depth change) must not overwrite the state the newest load owns.
  const loadSeqRef = useRef(0);
  // Each patch remembers the newest load that had already started when the
  // write completed. Only those loads may need the patch overlaid; a later
  // load must be free to observe newer on-disk / external changes.
  const pendingSidecarPatchesRef = useRef(
    new Map<string, { meta: SidecarMeta; loadSeq: number }>()
  );
  // A write is a patch, the same as in main (`mergeSidecarPatch`): it changes
  // the fields it names and the mirror keeps the rest, so the list never shows
  // a file as tagless between a description save and the next refresh.
  const applySidecarUpdates = useCallback(
    (updates: readonly { path: string; meta: SidecarMeta }[]) => {
      if (updates.length === 0) return;
      const loadSeq = loadSeqRef.current;
      for (const { path, meta } of updates) {
        pendingSidecarPatchesRef.current.set(path, { meta, loadSeq });
      }
      setSidecarsByPath((previous) => {
        const next = new Map(previous);
        for (const { path, meta } of updates) {
          next.set(path, mergeSidecarPatch(previous.get(path), meta));
        }
        return next;
      });
    },
    []
  );

  const load = useCallback(
    async (dirPath: string) => {
      const seq = ++loadSeqRef.current;
      const isCurrent = () => seq === loadSeqRef.current;
      // A load/navigation/refresh starts a new health snapshot; never carry a
      // previous directory's persistent warning into this one.
      setSidecarIssues([]);
      if (!dirPath) {
        setRawFiles([]);
        setRawDirs([]);
        setSidecarsByPath(new Map());
        setRecursiveTruncated(false);
        setFlatTruncated(false);
        setError(null);
        // The previous load may have set the spinner and then been superseded
        // by this empty-path call; without this reset the loading state sticks
        // forever (visible as a permanent skeleton after the last location is
        // removed).
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        // Listing (flat + recursive) and folder metadata reads are confined to
        // the registered locations (docs/13 §13); on the first mount this
        // effect runs before Root has pushed the roots.
        await waitForAllowedRoots();
        if (!isCurrent()) return;
        if (debouncedDepth <= 1) {
          // Fast path: current dir only. Same behavior as before H.24.
          // `limit` bounds the main-side `stat` fan-out and the IPC payload;
          // `length >= limit` is the same "may be a sample" signal the
          // recursive path reads off `MAX_RECURSIVE_ENTRIES` (docs/15).
          const list = await ipcApi.listDirectory(dirPath, {
            limit: MAX_DIRECTORY_ENTRIES,
          });
          if (!isCurrent()) return;
          // Flat list. `isListedEntryName` is the same predicate the recursive
          // scan and the directory tree use: `.whale` is never listed (it
          // holds the location's tags, not user content) even with hidden
          // files shown (docs/10 §17).
          const visible = list.filter((e) => isListedEntryName(e.name, showHiddenFiles));
          setRawFiles(visible.filter((e) => !e.isDirectory));
          setRawDirs(visible.filter((e) => e.isDirectory));
          setRecursiveTruncated(false);
          setFlatTruncated(list.length >= MAX_DIRECTORY_ENTRIES);

          // Read sidecars via the existing per-dir IPC. Result is keyed by
          // basename; remap to full path so consumers can `get(entry.path)`.
          const names = visible.map((e) => e.name);
          let sidecarMap: Record<string, SidecarMeta> = {};
          try {
            const detailed = await ipcApi.readSidecarsDetailed(dirPath, names);
            if (!isCurrent()) return;
            sidecarMap = detailed.sidecars;
            setSidecarIssues(detailed.issues);
          } catch (error) {
            // Best-effort: an unexpected IPC failure yields no health snapshot.
            // A stale load must not clear the health issues of the directory
            // that superseded it.
            if (!isCurrent()) return;
            // Without this the folder silently rendered every entry as
            // tagless — indistinguishable from "the user removed all tags".
            // Record an issue so the tag-health surface can show it, and tell
            // the user once per failed read.
            setSidecarIssues([
              {
                kind: 'unreadable',
                reason: 'io',
                dirPath,
                sidecarPath: `${dirPath}${dirPath.includes('\\') ? '\\' : '/'}${META_DIR}`,
              },
            ]);
            notifyApp(translateRef.current('sidecarReadFailed'));
            console.warn(
              '[DirectoryContent] failed to read sidecar metadata:',
              dirPath,
              error
            );
          }
          const byPath = new Map<string, SidecarMeta | undefined>();
          for (const e of visible) {
            const meta = sidecarMap[e.name];
            if (meta) byPath.set(e.path, meta);
          }
          for (const e of visible) {
            const patch = pendingSidecarPatchesRef.current.get(e.path);
            if (patch !== undefined && seq <= patch.loadSeq) {
              byPath.set(e.path, mergeSidecarPatch(byPath.get(e.path), patch.meta));
            }
          }
          setSidecarsByPath(byPath);
        } else {
          // Recursive scan. The IPC returns files AND directories in
          // scan order; we split by isDirectory for the R3 separation.
          let scan: DirEntry[] = [];
          try {
            scan = await ipcApi.listDirectoryRecursive(dirPath, {
              maxDepth: debouncedDepth,
            });
          } catch (e) {
            if (!isCurrent()) return;
            setError(e instanceof Error ? e.message : String(e));
            setRawFiles([]);
            setRawDirs([]);
            setSidecarsByPath(new Map());
            setRecursiveTruncated(false);
            return;
          }
          if (!isCurrent()) return;
          setRecursiveTruncated(scan.length >= MAX_RECURSIVE_ENTRIES);
          const visibleScan = filterRecursiveEntries(scan, dirPath, showHiddenFiles);
          const files = visibleScan.filter((e) => !e.isDirectory);
          const dirs = visibleScan.filter((e) => e.isDirectory);
          setRawFiles(files);
          setRawDirs(dirs);

          // Batch read sidecars for visible entries in one IPC. Hidden
          // descendants are excluded together with their hidden ancestors.
          const allPaths = visibleScan.map((e) => e.path);
          const byPath = new Map<string, SidecarMeta | undefined>();
          try {
            if (allPaths.length === 0) {
              // An empty recursive scan has no file whose dirname can select the
              // bulk reader. Still inspect the root's own wsd.json for health.
              const root = await ipcApi.readSidecarsDetailed(dirPath, []);
              if (!isCurrent()) return;
              setSidecarIssues(root.issues);
            } else {
              const detailed = await ipcApi.readSidecardsForPathsDetailed(allPaths);
              if (!isCurrent()) return;
              setSidecarIssues(detailed.issues);
              // Filter to existing definitions only (skip undefined).
              for (const [k, v] of Object.entries(detailed.sidecars)) {
                if (v) byPath.set(k, v);
              }
            }
          } catch {
            // Best-effort: an unexpected IPC failure yields no health snapshot.
            if (!isCurrent()) return;
            setSidecarIssues([]);
          }
          for (const e of visibleScan) {
            const patch = pendingSidecarPatchesRef.current.get(e.path);
            if (patch !== undefined && seq <= patch.loadSeq) {
              byPath.set(e.path, mergeSidecarPatch(byPath.get(e.path), patch.meta));
            }
          }
          setSidecarsByPath(byPath);
        }
      } catch (e) {
        if (!isCurrent()) return;
        setError(e instanceof Error ? e.message : String(e));
        setRawFiles([]);
        setRawDirs([]);
        setSidecarsByPath(new Map());
        setRecursiveTruncated(false);
      } finally {
        // A stale load must not clear state owned by the newest load. Once the
        // newest load settles (success or failure), no older read can commit,
        // so all outstanding patches have reached their terminal consumer.
        if (isCurrent()) {
          pendingSidecarPatchesRef.current.clear();
          setLoading(false);
        }
      }
    },
    [debouncedDepth, showHiddenFiles]
  );

  // Reload whenever the current directory or depth changes.
  useEffect(() => {
    void load(currentDirectoryPath);
  }, [currentDirectoryPath, debouncedDepth, load]);

  // Load this folder's view overrides (perspective / entrySize) from wsm.json.
  // Reset to "no override" first so a slow read can't leak the previous folder's
  // view onto this one.
  useEffect(() => {
    setFolderView(undefined);
    setFolderEntrySize(undefined);
    if (!currentDirectoryPath) return;
    let cancelled = false;
    void (async () => {
      try {
        const meta = await ipcApi.readFolderMeta(currentDirectoryPath);
        if (cancelled) return;
        // Forward-migrate the perspective literal in case the folder's
        // `.whale/wsm.json` still carries the pre-H.19 `'mindmap'` value.
        setFolderView(migrateViewMode(meta.perspective));
        setFolderEntrySize(meta.entrySize);
      } catch {
        // Missing/unreadable wsm.json → keep defaults (best-effort).
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentDirectoryPath]);

  const viewMode: ViewMode = folderView ?? defaultViewMode;
  const entrySize = folderEntrySize ?? defaultEntrySize;

  const setViewMode = useCallback(
    (mode: ViewMode) => {
      setFolderView(mode); // optimistic, instant switch
      if (!currentDirectoryPath) return;
      void ipcApi
        .writeFolderMeta(currentDirectoryPath, { perspective: mode })
        .catch(reportFolderMetaWriteFailure);
    },
    [currentDirectoryPath, reportFolderMetaWriteFailure]
  );

  // Debounce the entrySize write: dragging the zoom fires many steps, but only
  // the settled value needs to hit disk. The UI updates instantly regardless.
  const entrySizeWriteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setEntrySize = useCallback(
    (px: number) => {
      setFolderEntrySize(px);
      if (!currentDirectoryPath) return;
      if (entrySizeWriteTimer.current) clearTimeout(entrySizeWriteTimer.current);
      entrySizeWriteTimer.current = setTimeout(() => {
        void ipcApi
          .writeFolderMeta(currentDirectoryPath, { entrySize: px })
          .catch(reportFolderMetaWriteFailure);
      }, 400);
    },
    [currentDirectoryPath, reportFolderMetaWriteFailure]
  );

  // Clear a pending debounced entrySize write if the provider unmounts mid-drag
  // (the provider lives at the app root so this is mostly defensive).
  useEffect(
    () => () => {
      if (entrySizeWriteTimer.current) clearTimeout(entrySizeWriteTimer.current);
    },
    []
  );

  // `refresh` outlives the render that created it: an import, bulk move or
  // zip that finishes after the user navigated elsewhere must re-read the
  // directory on screen NOW — a closure over the path at start time would
  // swap the list back to the old folder while the tree shows the new one.
  const currentDirectoryPathRef = useRef(currentDirectoryPath);
  // Written after commit, not during render: a ref assigned while rendering
  // can hold the path of a render that is never committed.
  useEffect(() => {
    currentDirectoryPathRef.current = currentDirectoryPath;
  }, [currentDirectoryPath]);
  const refresh = useCallback(
    () => load(currentDirectoryPathRef.current),
    [load]
  );

  // docs/04 §10: external changes under the current location (fs.watch) —
  // refresh the file area when a watcher flush touches the open directory.
  // Trailing 300ms debounce: a burst (git checkout, unzip, big copy) reloads
  // once, not per event; capped at 1s so back-to-back flushes cannot keep
  // postponing the reload indefinitely.
  useEffect(() => {
    if (!currentDirectoryPath) return undefined;
    const coalescer = createChangeCoalescer(
      () => {
        void load(currentDirectoryPath);
      },
      { debounceMs: LIST_WATCH_DEBOUNCE_MS, maxWaitMs: LIST_WATCH_MAX_WAIT_MS }
    );
    const off = ipcApi.onDirChanged((ev) => {
      if (!isSameOrDescendant(ev.rootPath, currentDirectoryPath)) return;
      const touches =
        ev.paths.length === 0 || // watch buffer overflow — blanket refresh
        // `''` = the watcher lost the event's name: treat as "anything".
        ev.paths.includes('') ||
        ev.paths.some((rel) =>
          isSameOrDescendant(currentDirectoryPath, `${ev.rootPath}/${rel}`)
        );
      if (!touches) return;
      coalescer.push();
    });
    return () => {
      off();
      coalescer.cancel();
    };
  }, [currentDirectoryPath, load]);

  // H.24 R3: the list shows BOTH files and directories at any depth. `dirs`
  // is also exposed separately so FolderViz can rebuild its tree from the
  // recursive scan; the other 8 views just render `entries` like before.
  const unorderedEntries = useMemo(
    () => [...rawFiles, ...rawDirs],
    [rawFiles, rawDirs]
  );
  const entries = useMemo(
    () => [...unorderedEntries].sort((a, b) => compareEntries(a, b, sort)),
    [unorderedEntries, sort]
  );

  const dirs = useMemo(
    () => [...rawDirs].sort((a, b) => compareEntries(a, b, sort)),
    [rawDirs, sort]
  );

  // H.24 R1/R2: build path-keyed tag/desc/geo projections from sidecarsByPath.
  // Filename-embedded tags are merged in too (same logic as the old
  // TagMetaContext, but keyed by path).
  // Build all three path-keyed projections in a SINGLE pass over the unsorted
  // entries. Sorting changes display order only, so it must not rebuild these
  // content-identical Maps.
  const { tagsByName, descByName, geoByName } = useMemo(() => {
    const tags = new Map<string, string[]>();
    const desc = new Map<string, string>();
    const geo = new Map<string, { lat: number; lng: number } | null>();
    for (const e of unorderedEntries) {
      const sc = sidecarsByPath.get(e.path);
      const sideTags = sc?.tags;
      const merged = [
        ...new Set([...extractTags(e.name), ...(sideTags ?? [])]),
      ];
      if (merged.length > 0) tags.set(e.path, merged);
      if (sc?.description) desc.set(e.path, sc.description);
      geo.set(e.path, sideTags ? geoPointFromTags(sideTags) : null);
    }
    return { tagsByName: tags, descByName: desc, geoByName: geo };
  }, [unorderedEntries, sidecarsByPath]);

  // Two memoized context values (L11): meta carries ordered entries and the
  // stable content projections; ui carries loading / sort / viewMode controls.
  // Sorting updates the ordered arrays without rebuilding the three Maps.
  const metaValue = useMemo<DirectoryContentMetaValue>(
    () => ({
      entries,
      dirs,
      tagsByName,
      descByName,
      geoByName,
      recursiveTruncated,
      flatTruncated,
      sidecarIssues,
    }),
    [
      entries,
      dirs,
      tagsByName,
      descByName,
      geoByName,
      recursiveTruncated,
      flatTruncated,
      sidecarIssues,
    ]
  );
  const uiValue = useMemo<DirectoryUIValue>(
    () => ({
      loading,
      error,
      sort,
      setSort,
      refresh,
      applySidecarUpdates,
      viewMode,
      entrySize,
      setViewMode,
      setEntrySize,
    }),
    [
      loading,
      error,
      sort,
      setSort,
      refresh,
      applySidecarUpdates,
      viewMode,
      entrySize,
      setViewMode,
      setEntrySize,
    ]
  );

  return (
    <DirectoryContentContext.Provider value={metaValue}>
      <DirectoryUIContext.Provider value={uiValue}>
        {children}
      </DirectoryUIContext.Provider>
    </DirectoryContentContext.Provider>
  );
}

// Re-export the constant for tests / external callers; not part of the
// public context value shape.
export { MAX_RECURSIVE_ENTRIES } from '../domain/recursive-entries';
// Re-export EMPTY_MAPS so legacy callers (e.g. TagMetaContext during the
// cut-over window) can fall back to the same shape without a new allocation.
export { EMPTY_MAPS };
