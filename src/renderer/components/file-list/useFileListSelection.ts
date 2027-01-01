import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MutableRefObject } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  useFocusIndexStore,
  type FocusIndexSetter,
  type FocusIndexStore,
} from '../focus-store';

/** Tri-state for the list header's select-all checkbox. */
export type SelectAllState = 'checked' | 'indeterminate' | 'unchecked';

export type SelectionSubscription = (listener: () => void) => () => void;
const noSubscription: SelectionSubscription = () => () => undefined;

/** React compares one boolean per mounted cell, including recycled grid slots. */
export function useCellSelected(
  entry: DirEntry | undefined,
  isSelected: (entry: DirEntry) => boolean,
  subscribe: SelectionSubscription = noSubscription
): boolean {
  const read = () => !!entry && isSelected(entry);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Selection + keyboard-focus state extracted from `FileList` (P2 FileList
 * split). The Set stays in a ref that is mutated in place; `selectedTick` is
 * the revision counter that invalidates the memos reading it (P0-3: avoids an
 * O(n) Set allocation per interaction and keeps the Set identity stable so
 * Row's drag payload memo doesn't churn).
 */
export interface FileListSelection {
  /** Mutated-in-place selection; identity only changes on a full replace. */
  selectedPathsRef: MutableRefObject<Set<string>>;
  /** Revision counter bumped whenever the Set's contents change. */
  selectedTick: number;
  bumpSelection: () => void;
  /** Back-compat shim used by `useListCommands`: updater over the live ref. */
  setSelected: (updater: (prev: Set<string>) => Set<string>) => void;
  isSelected: (entry: DirEntry) => boolean;
  subscribeSelection: SelectionSubscription;
  /** Visible entries that are selected (kept in `visible` order). */
  selectedEntries: DirEntry[];
  selectAllState: SelectAllState;
  selectAll: () => void;
  toggleSelectAll: () => void;
  clearSelection: () => void;
  /**
   * Selection gesture on the visible row at `index`:
   *  - Shift: add the inclusive range from the anchor to here (easy multi-pick).
   *  - Ctrl / Cmd: toggle just this row and make it the new anchor.
   *  - Plain click: select only this row (so the properties tray updates).
   */
  selectRow: (
    index: number,
    mods: { shift: boolean; toggle: boolean }
  ) => void;
  focusIndex: number | null;
  setFocusIndex: FocusIndexSetter;
  /**
   * The same cursor as a store with a stable identity. It goes into the
   * per-cell data bag (see `focus-store.ts`): each row subscribes by itself,
   * so moving the cursor re-renders two rows instead of every mounted one.
   */
  focusStore: FocusIndexStore;
}

export interface UseFileListSelectionOptions {
  /** List and grid cells subscribe individually. Other views use the revision. */
  virtualized?: boolean;
  /** Reuse the path index already built by useVisibleEntries. */
  entryIndex?: (path: string) => number;
  /** Current visible (post tag-filter), sorted entries. */
  visible: DirEntry[];
  /** Selection is scoped to the directory it was made in. */
  currentDirectoryPath: string;
  /**
   * Reveal the properties tray on a selection gesture. Passed in (rather than
   * dispatching here) so this hook stays free of Redux/actions; callers must
   * memoize it, exactly like the `trayVisible` dependency it replaces.
   */
  ensureTrayVisible: () => void;
}

export function useFileListSelection({
  visible,
  virtualized = false,
  entryIndex,
  currentDirectoryPath,
  ensureTrayVisible,
}: UseFileListSelectionOptions): FileListSelection {
  const selectedPathsRef = useRef<Set<string>>(new Set());
  const [selectedTick, setSelectedTick] = useState(0);
  const listeners = useRef(new Set<() => void>());
  const subscribeSelection = useCallback<SelectionSubscription>((listener) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);
  const bumpSelection = useCallback(() => {
    setSelectedTick((x) => (x + 1) & 0xffff);
    for (const listener of [...listeners.current]) listener();
  }, []);

  // H.23 P1-1 keyboard navigation: focusIndex is the row index the user is
  // currently focused on (via ↑↓ / Home / End / click). Row visuals + the
  // ref-based keyboard handler both read this. It lives in a store rather than
  // plain state so the value handed to rows keeps one identity: this component
  // still renders on every change, the rows that do not care do not.
  const { focusIndex, setFocusIndex, store: focusStore } = useFocusIndexStore();

  // A gallery index and a list index can denote different files. Keep the
  // cursor on the same path across a view switch, filter or re-sort, before
  // keyboard commands can target the new row at the old numeric index.
  const previousVisible = useRef(visible);
  useLayoutEffect(() => {
    const previous = previousVisible.current;
    previousVisible.current = visible;
    const index = focusStore.get();
    if (previous === visible || index === null) return;
    const path = previous[index]?.path;
    if (path && path === visible[index]?.path) return;
    const next = path ? entryIndex?.(path) ?? visible.findIndex((e) => e.path === path) : -1;
    setFocusIndex(next < 0 ? null : next);
  }, [visible, entryIndex, focusStore, setFocusIndex]);

  // Back-compat shim: a few call sites (notably `useListCommands`) update
  // selection by passing an `updater: (prev) => Set<string>` callback. We
  // keep that contract by reading the current ref, computing `next`, and
  // aliasing iff changed. No allocation when the updater returns the same
  // Set (e.g. no-op click handlers).
  const setSelected = useCallback(
    (updater: (prev: Set<string>) => Set<string>) => {
      const prev = selectedPathsRef.current;
      const next = updater(prev);
      if (next === prev) return;
      selectedPathsRef.current = next;
      bumpSelection();
    },
    [bumpSelection]
  );

  const selectedEntries = useMemo(() => {
    // `selectedPathsRef` is mutated in place; `selectedTick` is the revision
    // counter that tells this memo the Set changed. Read it so the dependency
    // is real (exhaustive-deps otherwise flags it as unnecessary).
    void selectedTick;
    const selected = selectedPathsRef.current;
    if (!selected.size) return [];
    if (entryIndex && selected.size === 1) {
      const [path] = selected;
      const index = entryIndex(path);
      return index < 0 ? [] : [visible[index]];
    }
    // Sparse selections can use the shared path index. Sort only the hits
    // into display order. For dense ranges a linear pass stays cheaper.
    if (entryIndex && selected.size * Math.log2(selected.size + 1) < visible.length) {
      const indices: number[] = [];
      for (const path of selected) {
        const index = entryIndex(path);
        if (index >= 0) indices.push(index);
      }
      indices.sort((a, b) => a - b);
      return indices.map((index) => visible[index]);
    }
    return visible.filter((e) => selected.has(e.path));
  }, [visible, entryIndex, selectedTick]);

  // Non-virtualized perspectives still rely on a changed data bag.
  const revision = virtualized ? 0 : selectedTick;
  const isSelected = useCallback(
    (entry: DirEntry) => {
      void revision;
      return selectedPathsRef.current.has(entry.path);
    },
    [revision]
  );

  // Anchor row for Shift range-selection (the last row toggled without Shift).
  // Keyed by PATH, not by index: `visible` is re-sorted / filtered between
  // clicks, so a stored index addresses a different row afterwards — or none
  // at all once the filter shrank the list, which made the range loop read
  // PAST the end of `visible` (TypeError before `bumpSelection`, leaving a
  // half-applied invisible selection behind). The path is looked up in the
  // CURRENT list on every Shift click; an anchor that is no longer visible
  // degrades to a plain click instead.
  const selectAnchorPathRef = useRef<string | null>(null);

  /**
   * P0-3: the Set is mutated in place; rerender is triggered by
   * `bumpSelection`. This keeps the Set identity stable across toggles, which
   * downstream of `cellData.selectedPaths` (P0-4) means Row's dragItem memo
   * doesn't churn on every click.
   *
   * H.23 P1-1: every click also moves keyboard focus to the same row, so
   * subsequent arrow nav starts from where the user clicked. Clicking a
   * file/folder should always bring the properties tray back — the user
   * having closed it once shouldn't suppress it for every later click. (A
   * toggle-off that empties the selection still hides the tray via the
   * `selectedEntries.length > 0` render guard, so this is safe to set
   * unconditionally on any selection gesture.)
   */
  const selectRow = useCallback(
    (index: number, mods: { shift: boolean; toggle: boolean }) => {
      const entry = visible[index];
      if (!entry) return;
      setFocusIndex(index);
      ensureTrayVisible();
      const set = selectedPathsRef.current;
      let mutated = false;
      const anchorPath = selectAnchorPathRef.current;
      const anchorIndex =
        !mods.shift || anchorPath === null
          ? -1
          : entryIndex?.(anchorPath) ?? visible.findIndex((e) => e.path === anchorPath);
      if (mods.shift && anchorIndex >= 0) {
        // Both bounds are valid indices of the CURRENT `visible` list.
        const [lo, hi] =
          anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
        for (let i = lo; i <= hi; i += 1) {
          const p = visible[i].path;
          if (!set.has(p)) {
            set.add(p);
            mutated = true;
          }
        }
        // anchor is preserved so a follow-up Shift-click re-extends from it.
      } else if (mods.toggle) {
        if (set.has(entry.path)) set.delete(entry.path);
        else set.add(entry.path);
        selectAnchorPathRef.current = entry.path;
        mutated = true;
      } else {
        // Plain click: single-select the row.
        if (set.size !== 1 || !set.has(entry.path)) {
          set.clear();
          set.add(entry.path);
          mutated = true;
        }
        selectAnchorPathRef.current = entry.path;
      }
      if (mutated) bumpSelection();
    },
    [visible, entryIndex, ensureTrayVisible, setFocusIndex, bumpSelection]
  );

  const clearSelection = useCallback(() => {
    const set = selectedPathsRef.current;
    if (set.size === 0) return;
    set.clear();
    selectAnchorPathRef.current = null;
    bumpSelection();
  }, [bumpSelection]);

  // Selection is scoped to the directory it was made in: a Set left over from
  // the previous folder made the header claim "8 selected" (and the tri-state
  // box claim checked) while bulk actions only touched the intersection with
  // the new `visible` list. Reset it whenever the directory changes.
  useEffect(() => {
    clearSelection();
  }, [currentDirectoryPath, clearSelection]);

  // Tri-state select-all for the list-view column header. Compared against the
  // CURRENT `visible` array so the header always reflects what the user sees
  // (post-filter / post-search). Comparing Set size to visible.length was wrong
  // whenever the previous folder contributed extra selected paths.
  const selectAllState: SelectAllState = selectedEntries.length === 0
    ? 'unchecked'
    : selectedEntries.length === visible.length ? 'checked' : 'indeterminate';

  const selectAll = useCallback(() => {
    if (!visible.length) return;
    ensureTrayVisible();
    // Fill every visible entry, preserving any out-of-visible selections.
    const set = selectedPathsRef.current;
    let mutated = false;
    for (const e of visible) {
      if (!set.has(e.path)) {
        set.add(e.path);
        mutated = true;
      }
    }
    // After a fill, the shift-range anchor no longer points at a sensible row.
    selectAnchorPathRef.current = null;
    if (mutated) bumpSelection();
  }, [visible, ensureTrayVisible, bumpSelection]);

  const toggleSelectAll = selectAllState === 'checked' ? clearSelection : selectAll;

  return {
    selectedPathsRef,
    selectedTick,
    bumpSelection,
    setSelected,
    isSelected,
    subscribeSelection,
    selectedEntries,
    selectAllState,
    selectAll,
    toggleSelectAll,
    clearSelection,
    selectRow,
    focusIndex,
    setFocusIndex,
    focusStore,
  };
}
