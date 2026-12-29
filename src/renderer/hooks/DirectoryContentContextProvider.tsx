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

import type { DirEntry, SidecarIssue, SidecarReadResult } from '../../shared/ipc-types';
import { expandDirectory, type DirectoryProgress, type DirectoryResult } from '../../shared/directory-stream';
import { createDirectoryStream } from '../domain/directory-stream';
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

import { createChangeCoalescer } from '../domain/change-coalescer';
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_RECURSIVE_ENTRIES,
  filterRecursiveEntries,
  projectDirectory,
} from '../domain/recursive-entries';
import type { RootState } from '-/reducers';
import { ipcApi } from '-/services/ipc-api';
import { joinPath } from '-/services/path-util';
import { waitForAllowedRoots } from '-/services/allowed-roots';
import { directoryChangeBatch, mergeDirectoryChanges } from '../domain/directory-changes';
import { isReadOnlyRefusal } from '-/services/errors';
import { useCurrentLocationContext } from './CurrentLocationContextProvider';

interface DirectoryMetadata {
  byPath: ReadonlyMap<string, SidecarMeta | undefined>;
  held?: ReadonlySet<string>;
  prepared?: { paths: string[]; value: ReturnType<typeof projectDirectory> };
}

// Sidecars use exact names even for a case-only rename on Windows. An existing
// entry under the new spelling must keep its own metadata while under review.
function sidecarKey(path: string) {
  return path.replace(/\\/g, '/');
}

/** A successful write to the old path can arrive after main identified its
 * new owner. Hide that reply, including patches buffered during this read. */
function checkedMetadata(
  byPath: Map<string, SidecarMeta | undefined>,
  issues: SidecarIssue[]
): DirectoryMetadata {
  const held = new Set<string>();
  for (const issue of issues) {
    if (issue.kind === 'ownership') held.add(sidecarKey(joinPath(issue.dirPath, issue.sourceName)));
  }
  if (!held.size) return { byPath };
  for (const path of byPath.keys()) {
    if (held.has(sidecarKey(path))) byPath.delete(path);
  }
  return { byPath, held };
}

function samePaths(paths: string[], entries: DirEntry[]) {
  return paths.length === entries.length && entries.every((e, i) => e.path === paths[i]);
}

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
  /** True when the flat listing exceeded `MAX_DIRECTORY_ENTRIES`.
   *  Optional for the same reason as
   *  `sidecarIssues`: lightweight context stubs stay source-compatible. */
  flatTruncated?: boolean;
  /** Unreadable metadata or unresolved ownership from the latest load. Optional only so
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
const FLAT_WATCH_DEBOUNCE_MS = 24;
const RECURSIVE_WATCH_DEBOUNCE_MS = 300;
const LIST_WATCH_MAX_WAIT_MS = 1000;

const EMPTY_MAPS = {
  tagsByName: new Map<string, string[]>(),
  descByName: new Map<string, string>(),
  geoByName: new Map<string, { lat: number; lng: number } | null>(),
};

const EMPTY_CONTENT: DirectoryContentMetaValue = {
  ...EMPTY_MAPS,
  entries: [],
  dirs: [],
  recursiveTruncated: false,
  flatTruncated: false,
  sidecarIssues: [],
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
  const { currentDirectoryPath, reveal } = useCurrentLocationContext();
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

  // Identity stays stable across attribute batches. Only names and paths
  // feed the content projections, so size/date updates can reuse all maps.
  const [{ rows, identity, ordered }, setListing] = useState<{
    rows: DirEntry[]; identity: DirEntry[]; ordered: boolean;
  }>({ rows: [], identity: [], ordered: false });
  const [listedPath, setListedPath] = useState('');
  const [reading, setLoading] = useState(false);
  const [readError, setError] = useState<string | null>(null);
  // A new path must not expose the previous folder's actionable rows, even
  // for the render before the load effect starts. Retain same-folder rows.
  const switching = currentDirectoryPath !== listedPath;
  const loading = reading || (switching && !!currentDirectoryPath);
  const error = switching ? null : readError;
  const [sort, setSort] = useState<SortState>({ key: 'name', dir: 'asc' });
  const [metadata, setMetadata] = useState<DirectoryMetadata>(() => ({ byPath: new Map() }));
  // Keep just the last large projection. Compare the new reply verbatim
  // before reuse, including external changes invisible to the watcher.
  const previousFlat = useRef<{
    dir: string; raw: string; metadata: DirectoryMetadata;
  } | null>(null);
  const [recursiveTruncated, setRecursiveTruncated] = useState(false);
  const [flatTruncated, setFlatTruncated] = useState(false);
  const [sidecarIssues, setSidecarIssues] = useState<SidecarIssue[]>([]);
  // Per-folder view overrides from `.whale/wsm.json`; undefined → use the global
  // default. Reloaded on every directory change.
  const [folderView, setFolderView] = useState<ViewMode | undefined>(undefined);
  // A reveal needs a selectable file row, even in a folder remembered as
  // a gallery or graph. This override never changes the folder's wsm.json.
  const [dismissedReveal, dismissReveal] = useState<typeof reveal>();
  const savedView = folderView ?? defaultViewMode;
  const viewMode: ViewMode = reveal && reveal !== dismissedReveal && savedView !== 'grid'
    ? 'list' : savedView;
  const [folderEntrySize, setFolderEntrySize] = useState<number | undefined>(
    undefined
  );

  // Monotonic token: a slow load for a previous directory (or an older
  // refresh / depth change) must not overwrite the state the newest load owns.
  const loadSeqRef = useRef(0);
  // Watcher bursts may outlast an entire scan on a large or remote folder.
  // Let a pending read publish its result, then recheck once for later changes.
  const afterLoadRef = useRef<(() => void) | null>(null);
  const takePendingChange = useCallback(() => {
    const change = afterLoadRef.current;
    afterLoadRef.current = null;
    return change;
  }, []);
  // Only the active load needs to overlay writes onto its older snapshot.
  // Don't retain an extra copy of a large batch when no read is in flight.
  const pendingSidecarPatchesRef = useRef<Map<string, SidecarMeta> | null>(null);
  // A write is a patch, the same as in main (`mergeSidecarPatch`): it changes
  // the fields it names and the mirror keeps the rest, so the list never shows
  // a file as tagless between a description save and the next refresh.
  const applySidecarUpdates = useCallback(
    (updates: readonly { path: string; meta: SidecarMeta }[]) => {
      if (updates.length === 0) return;
      const patches = pendingSidecarPatchesRef.current;
      if (patches) {
        for (const { path, meta } of updates) {
          // Keep explicit clears (empty tags / description) until replay.
          patches.set(path, { ...patches.get(path), ...meta });
        }
      }
      setMetadata((previous) => {
        const next = new Map(previous.byPath);
        for (const { path, meta } of updates) {
          if (previous.held?.has(sidecarKey(path))) continue;
          next.set(path, mergeSidecarPatch(next.get(path), meta));
        }
        return { byPath: next, held: previous.held };
      });
    },
    []
  );

  // Only a complete, healthy, untruncated flat listing can accept deltas.
  const flatRef = useRef<{ dirPath: string; showHiddenFiles: boolean; entries: DirEntry[] } | null>(null);
  const canPreview = useRef(false);
  useEffect(() => {
    canPreview.current = sort.key === 'name' && sort.dir === 'asc' &&
      (viewMode === 'list' || viewMode === 'grid');
  }, [sort, viewMode]);

  const load = useCallback(
    async (dirPath: string, force = false, changed?: string[]) => {
      const base = flatRef.current;
      flatRef.current = null;
      const seq = ++loadSeqRef.current;
      takePendingChange(); // this new scan already covers earlier events
      let active = true;
      const isCurrent = () => active && seq === loadSeqRef.current;
      const patches = new Map<string, SidecarMeta>();
      pendingSidecarPatchesRef.current = dirPath ? patches : null;
      // A load/navigation/refresh starts a new health snapshot; never carry a
      // previous directory's persistent warning into this one.
      setSidecarIssues([]);
      if (!dirPath) {
        setListedPath('');
        setListing({ rows: [], identity: [], ordered: false });
        previousFlat.current = null;
        setMetadata({ byPath: new Map() });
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
        // the registered locations (docs/13 §10); on the first mount this
        // effect runs before Root has pushed the roots.
        await waitForAllowedRoots();
        if (!isCurrent()) return;
        if (debouncedDepth <= 1) {
          const publish = (visible: DirEntry[], truncated: boolean, names = visible, sorted = true) => {
            setListedPath(dirPath);
            setListing({ rows: visible, identity: names, ordered: sorted });
            setRecursiveTruncated(false);
            setFlatTruncated(truncated);
          };
          if (changed && base?.dirPath === dirPath && base.showHiddenFiles === showHiddenFiles) {
            try {
              const update = await ipcApi.directoryChanges(dirPath, changed, showHiddenFiles);
              if (!isCurrent()) return;
              const merged = mergeDirectoryChanges(base.entries, changed, update);
              if (merged) {
                const detail = await ipcApi.readSidecarsDetailed(dirPath, update.entries.map((e) => e.name));
                if (!isCurrent()) return;
                if (detail.issues.length === 0) {
                  publish(merged.entries, false, merged.entries, false);
                  setMetadata((previous) => {
                    const next = new Map(previous.byPath);
                    for (const path of merged.removed) next.delete(path);
                    for (const e of update.entries) {
                      const meta = detail.sidecars[e.name];
                      const patch = patches.get(e.path);
                      if (patch) next.set(e.path, mergeSidecarPatch(meta, patch));
                      else if (meta) next.set(e.path, meta);
                    }
                    return { byPath: next };
                  });
                  flatRef.current = { dirPath, showHiddenFiles, entries: merged.entries };
                  return;
                }
                if (detail.issues.some((issue) => issue.kind === 'ownership')) {
                  // A change to one name can invalidate another row. Withhold
                  // the old tags immediately, even during a slow full rescan.
                  setSidecarIssues(detail.issues);
                  setMetadata((previous) => checkedMetadata(new Map(previous.byPath), detail.issues));
                }
              }
            } catch (error) {
              if (!isCurrent()) return;
              console.warn('[DirectoryContent] incremental read failed, rechecking directory', error);
            }
          }

          // Both phases have the same names. Resolve their tags once, before
          // exposing any provisional rows, and keep local writes overlaid.
          let previewOpen = !force && canPreview.current;
          let tagRead: Promise<boolean> | undefined;
          let names: DirEntry[] | undefined;
          const stream = createDirectoryStream();
          const visibleEntries = (list: DirEntry[]) => list.slice(0, MAX_DIRECTORY_ENTRIES)
            .filter((e) => isListedEntryName(e.name, showHiddenFiles));
          const readTags = async (visible: DirEntry[]): Promise<boolean> => {
            const names = visible.map((e) => e.name);
            let healthy = false;
            let sidecarMap: Record<string, SidecarMeta> = {};
            let issues: SidecarIssue[] = [];
            let raw: string | undefined;
            try {
              if (names.length >= 512) {
                raw = await ipcApi.directorySidecars(dirPath, JSON.stringify(names));
                if (!isCurrent()) return false;
                const cached = previousFlat.current;
                if (!patches.size && cached?.dir === dirPath && cached.raw === raw &&
                    cached.metadata.prepared && samePaths(cached.metadata.prepared.paths, visible)) {
                  setSidecarIssues([]);
                  setMetadata(cached.metadata);
                  return true;
                }
              }
              const detailed = raw !== undefined
                ? JSON.parse(raw) as SidecarReadResult
                : await ipcApi.readSidecarsDetailed(dirPath, names);
              if (!isCurrent()) return false;
              sidecarMap = detailed.sidecars;
              issues = detailed.issues;
              setSidecarIssues(detailed.issues);
              healthy = detailed.issues.length === 0;
            } catch (error) {
              if (!isCurrent()) return false;
              setSidecarIssues([{
                kind: 'unreadable',
                reason: 'io',
                dirPath,
                sidecarPath: `${dirPath}${dirPath.includes('\\') ? '\\' : '/'}${META_DIR}`,
              }]);
              notifyApp(translateRef.current('sidecarReadFailed'));
              console.warn('[DirectoryContent] failed to read sidecar metadata:', dirPath, error);
            }
            const byPath = new Map<string, SidecarMeta | undefined>();
            for (const e of visible) {
              const meta = Object.prototype.hasOwnProperty.call(sidecarMap, e.name)
                ? sidecarMap[e.name] : undefined;
              const patch = patches.get(e.path);
              if (patch) byPath.set(e.path, mergeSidecarPatch(meta, patch));
              else if (meta) byPath.set(e.path, meta);
            }
            const next = checkedMetadata(byPath, issues);
            if (healthy && raw && raw.length <= 2 * 1024 * 1024 && !patches.size) {
              next.prepared = {
                paths: visible.map((e) => e.path),
                value: projectDirectory(visible, byPath),
              };
              previousFlat.current = { dir: dirPath, raw, metadata: next };
            }
            setMetadata(next);
            return healthy;
          };
          let lastPaint: number | undefined;
          let previewCount = 0;
          const paintProgress = () => {
            if (!previewOpen || !isCurrent() || !canPreview.current || !names) return;
            const latest = stream.snapshot(MAX_DIRECTORY_ENTRIES);
            if (!latest) return;
            publish(latest, previewCount > MAX_DIRECTORY_ENTRIES, names);
            lastPaint = performance.now();
          };
          const preview = (payload: string) => {
            if (!previewOpen || !isCurrent()) return;
            const message = JSON.parse(payload) as DirectoryProgress;
            if (!stream.accept(message)) return;
            if ('head' in message) {
              previewCount = message.head.length + message.names.length;
              names = stream.snapshot(MAX_DIRECTORY_ENTRIES);
              if (names) {
                tagRead = readTags(names).then((healthy) => {
                  paintProgress();
                  return healthy;
                });
              }
            } else if (lastPaint !== undefined && performance.now() - lastPaint >= 150 &&
                message.offset + message.sizes.length < previewCount) {
              // Avoid a full React commit per IPC. A slow drive still shows
              // progress, and the final batch is published with completion.
              paintProgress();
            }
          };
          const options = { limit: MAX_DIRECTORY_ENTRIES + 1, showHiddenFiles };
          // Refreshes keep the old rows until all attributes and tags are ready.
          // Compact transport still requests a fresh, non-streaming scan.
          const snapshot = previewOpen
            ? await ipcApi.directorySnapshot(dirPath, options, preview)
            : await ipcApi.directorySnapshot(dirPath, { ...options, compact: true });
          previewOpen = false;
          if (!isCurrent()) return;
          const reply = JSON.parse(snapshot) as DirectoryResult;
          const result = 'names' in reply ? expandDirectory(reply) : reply;
          const complete = Array.isArray(result) ? undefined : stream.finish(result.complete);
          let list = Array.isArray(result) ? result : complete;
          if (!list) {
            // A lost, late or out-of-order message must never leave gaps.
            list = JSON.parse(await ipcApi.directorySnapshot(dirPath, options)) as DirEntry[];
            if (!isCurrent()) return;
          }
          const truncated = list.length > MAX_DIRECTORY_ENTRIES;
          const visible = complete && !truncated ? complete : visibleEntries(list);
          // A fast bulk stat can now finish before a large sidecar read.
          // Do not show actionable rows with missing or previous tags.
          let healthy = await tagRead;
          if (!isCurrent()) return;
          if (!complete && (!names || names.length !== visible.length ||
              visible.some((e, i) => e.name !== names?.[i].name))) {
            healthy = await readTags(visible);
          }
          if (!isCurrent()) return;
          publish(visible, truncated, complete ? names : visible);
          if (healthy && !truncated) {
            flatRef.current = { dirPath, showHiddenFiles, entries: visible };
          }
        } else {
          // Recursive scan. The IPC returns files AND directories in
          // scan order; we split by isDirectory for the R3 separation.
          const scan = await ipcApi.listDirectoryRecursive(dirPath, {
            maxDepth: debouncedDepth, showHiddenFiles, force,
          });
          if (!isCurrent()) return;
          const visibleScan = filterRecursiveEntries(
            scan.slice(0, MAX_RECURSIVE_ENTRIES), dirPath, showHiddenFiles
          );

          // Batch read sidecars for visible entries in one IPC. Hidden
          // descendants are excluded together with their hidden ancestors.
          const allPaths = visibleScan.map((e) => e.path);
          const byPath = new Map<string, SidecarMeta | undefined>();
          let issues: SidecarIssue[] = [];
          try {
            if (allPaths.length === 0) {
              // An empty recursive scan has no file whose dirname can select the
              // bulk reader. Still inspect the root's own wsd.json for health.
              const root = await ipcApi.readSidecarsDetailed(dirPath, []);
              if (!isCurrent()) return;
              issues = root.issues;
            } else {
              const detailed = await ipcApi.readSidecardsForPathsDetailed(allPaths);
              if (!isCurrent()) return;
              issues = detailed.issues;
              // Filter to existing definitions only (skip undefined).
              for (const [k, v] of Object.entries(detailed.sidecars)) {
                if (v) byPath.set(k, v);
              }
            }
          } catch {
            // Best-effort: an unexpected IPC failure yields no health snapshot.
            if (!isCurrent()) return;
          }
          if (patches.size) {
            for (const e of visibleScan) {
              const patch = patches.get(e.path);
              if (patch) byPath.set(e.path, mergeSidecarPatch(byPath.get(e.path), patch));
            }
          }
          // Publish together so a reused name never gets the previous listing's tags.
          setListedPath(dirPath);
          setRecursiveTruncated(scan.length > MAX_RECURSIVE_ENTRIES);
          setListing({ rows: visibleScan, identity: visibleScan, ordered: false });
          setSidecarIssues(issues);
          setMetadata(checkedMetadata(byPath, issues));
        }
      } catch (e) {
        if (!isCurrent()) return;
        setListedPath(dirPath);
        setError(e instanceof Error ? e.message : String(e));
        setListing({ rows: [], identity: [], ordered: false });
        setMetadata({ byPath: new Map() });
        setRecursiveTruncated(false);
        setFlatTruncated(false);
      } finally {
        // A stale load must not clear state owned by the newest load. Once the
        // newest load settles (success or failure), no older read can commit,
        // so all outstanding patches have reached their terminal consumer.
        if (isCurrent()) {
          pendingSidecarPatchesRef.current = null;
          setLoading(false);
          takePendingChange()?.();
        }
        active = false;
      }
    },
    [debouncedDepth, showHiddenFiles, takePendingChange]
  );

  // Reload whenever the current directory or depth changes.
  useEffect(() => {
    // Invalidate the most recent request, including any refresh that
    // superseded this effect's original read before cleanup.
    const requests = loadSeqRef;
    void load(currentDirectoryPath);
    return () => { requests.current++; };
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

  const entrySize = folderEntrySize ?? defaultEntrySize;

  const setViewMode = useCallback(
    (mode: ViewMode) => {
      dismissReveal(reveal);
      setFolderView(mode); // optimistic, instant switch
      if (!currentDirectoryPath) return;
      void ipcApi
        .writeFolderMeta(currentDirectoryPath, { perspective: mode })
        .catch(reportFolderMetaWriteFailure);
    },
    [currentDirectoryPath, reportFolderMetaWriteFailure, reveal]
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
  const refreshRef = useRef(() => load(currentDirectoryPath, true));
  // Written after commit, not during render: a ref assigned while rendering
  // can hold the path of a render that is never committed.
  useEffect(() => {
    refreshRef.current = () => load(currentDirectoryPath, true);
  }, [currentDirectoryPath, load]);
  const refresh = useCallback(() => refreshRef.current(), []);

  // docs/04 §10: external changes under the current location (fs.watch) —
  // refresh the file area when a watcher flush touches the open directory.
  // Coalesce short bursts, allowing a longer pause before recursive scans.
  // Continuous changes still trigger a check within a second.
  useEffect(() => {
    if (!currentDirectoryPath) return undefined;
    const changes = directoryChangeBatch(currentDirectoryPath, debouncedDepth);
    const coalescer = createChangeCoalescer(
      () => {
        // A watcher must not repeatedly supersede a still-running scan. New
        // navigation and explicit refreshes continue to take priority.
        if (pendingSidecarPatchesRef.current) {
          afterLoadRef.current = () => coalescer.push();
          return;
        }
        void load(currentDirectoryPath, true, changes.take());
      },
      {
        debounceMs: debouncedDepth === 1 ? FLAT_WATCH_DEBOUNCE_MS : RECURSIVE_WATCH_DEBOUNCE_MS,
        maxWaitMs: LIST_WATCH_MAX_WAIT_MS,
      }
    );
    const off = ipcApi.onDirChanged((ev) => {
      if (changes.add(ev)) coalescer.push();
    });
    return () => {
      off();
      afterLoadRef.current = null;
      coalescer.cancel();
    };
  }, [currentDirectoryPath, debouncedDepth, load]);

  // H.24 R3: the list shows BOTH files and directories at any depth. `dirs`
  // is also exposed separately so FolderViz can rebuild its tree from the
  // recursive scan; the other 8 views just render `entries` like before.
  const entries = useMemo(
    () => ordered && sort.key === 'name' && sort.dir === 'asc'
      ? rows
      : [...rows].sort((a, b) => compareEntries(a, b, sort)),
    [rows, sort, ordered]
  );
  const dirs = useMemo(() => entries.filter((e) => e.isDirectory), [entries]);

  const { tagsByName, descByName, geoByName } = useMemo(() => {
    const ready = metadata.prepared;
    return ready && samePaths(ready.paths, identity)
      ? ready.value : projectDirectory(identity, metadata.byPath);
  }, [identity, metadata]);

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
    <DirectoryContentContext.Provider value={switching ? EMPTY_CONTENT : metaValue}>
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
