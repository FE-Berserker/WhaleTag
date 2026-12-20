import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { SelectAllState } from './MapiqueFilterBar';
import type { TrayFilter } from './constants';

export interface TraySelectionParams {
  visibleTrayEntries: DirEntry[];
  visibleTrayEntriesRef: MutableRefObject<DirEntry[]>;
  trayFilter: TrayFilter;
  nameQuery: string;
  entries: DirEntry[];
  activeEntry: DirEntry | null;
  setActiveEntry: Dispatch<SetStateAction<DirEntry | null>>;
}

export interface TraySelection {
  selected: Set<string>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  selectAnchorRef: MutableRefObject<string | null>;
  selectRow: (index: number, mods: { shift: boolean; ctrl: boolean }) => void;
  selectAllState: SelectAllState;
  toggleSelectAll: () => void;
}

/**
 * Tray + marker selection: shift-range / ctrl-toggle row selection with a
 * path-keyed anchor, the tri-state "select all", and the effects that clear a
 * selection the filter / query / listing no longer shows. Extracted from
 * `MapiqueView.tsx` (docs/19 P3-30); the body is unchanged.
 */
export function useTraySelection({
  visibleTrayEntries,
  visibleTrayEntriesRef,
  trayFilter,
  nameQuery,
  entries,
  activeEntry,
  setActiveEntry,
}: TraySelectionParams): TraySelection {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Anchor of a shift-range selection, stored as a PATH rather than an index:
  // the tray reorders on pan/sort/filter and shrinks when the listing changes,
  // and a stale index used to read `tray[i].path` off the end of the array
  // (TypeError, whole view crashed). A path that is no longer in the tray is
  // simply treated as "no anchor".
  const selectAnchorRef = useRef<string | null>(null);

  const selectRow = useCallback(
    (index: number, mods: { shift: boolean; ctrl: boolean }) => {
      // P0-3: read the tray through a ref so this callback never changes
      // identity when the tray reorders (pan / sort / filter) — see the refs
      // above. Behaves identically to the prior closure-over-array version.
      const tray = visibleTrayEntriesRef.current;
      const entry = tray[index];
      if (!entry) return;
      setSelected((prev) => {
        const next = new Set(prev);
        const anchorIndex =
          selectAnchorRef.current === null
            ? -1
            : tray.findIndex((e) => e.path === selectAnchorRef.current);
        if (mods.shift && anchorIndex >= 0) {
          const [lo, hi] = anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
          for (let i = lo; i <= hi; i += 1) {
            const row = tray[i];
            // The tray can shrink between two clicks (filter / listing change):
            // read defensively instead of crashing the whole view on a hole.
            if (row) next.add(row.path);
          }
        } else if (mods.ctrl) {
          if (next.has(entry.path)) next.delete(entry.path);
          else next.add(entry.path);
          selectAnchorRef.current = entry.path;
        } else {
          next.clear();
          next.add(entry.path);
          selectAnchorRef.current = entry.path;
        }
        return next;
      });
      setActiveEntry(entry);
    },
    // P0-3: the tray snapshot is read through a ref on purpose; depending on
    // it would rebuild this callback (and every memo'd marker) on each pan /
    // sort, which is exactly the cost P0-3 removes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // H.4 (plan §H.4) extended for Mapique: an honest 3-state select-all that
  // doesn't lie when the user has out-of-tray selections (e.g. mid depth
  // change, or paths remembered from a previous directory).
  const inTraySelectedCount = useMemo(() => {
    let n = 0;
    for (const e of visibleTrayEntries) if (selected.has(e.path)) n += 1;
    return n;
  }, [visibleTrayEntries, selected]);
  const outOfTraySelectedCount = selected.size - inTraySelectedCount;
  const selectAllState = useMemo<'checked' | 'indeterminate' | 'unchecked'>(
    () => {
      if (selected.size === 0 || visibleTrayEntries.length === 0) return 'unchecked';
      if (inTraySelectedCount === visibleTrayEntries.length) return 'checked';
      return 'indeterminate';
    },
    [selected.size, inTraySelectedCount, visibleTrayEntries.length]
  );
  const toggleSelectAll = useCallback(() => {
    if (selectAllState === 'checked') {
      if (outOfTraySelectedCount > 0) {
        setSelected((prev) => {
          const next = new Set(prev);
          for (const e of visibleTrayEntries) next.delete(e.path);
          return next;
        });
      } else {
        setSelected(new Set());
      }
      selectAnchorRef.current = null;
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      for (const e of visibleTrayEntries) next.add(e.path);
      return next;
    });
    selectAnchorRef.current = null;
  }, [selectAllState, visibleTrayEntries, outOfTraySelectedCount]);

  // Clear selection when the filter changes so invisible items don't stay selected.
  useEffect(() => {
    setSelected(new Set());
    // The range anchor indexes the OLD tray; drop it so the next shift-click
    // starts a fresh range instead of spanning rows that just disappeared.
    selectAnchorRef.current = null;
  }, [trayFilter]);

  // P3-1: also clear selection when the name query changes — same rationale
  // as `trayFilter`: don't keep rows selected that are no longer visible.
  useEffect(() => {
    setSelected(new Set());
    selectAnchorRef.current = null;
  }, [nameQuery]);

  // Drop the active entry / selection if they left the current listing.
  useEffect(() => {
    if (activeEntry && !entries.some((e) => e.path === activeEntry.path)) {
      setActiveEntry(null);
    }
    setSelected((prev) => {
      const next = new Set(prev);
      for (const path of prev) {
        if (!entries.some((e) => e.path === path)) next.delete(path);
      }
      return next;
    });
  }, [entries, activeEntry, setActiveEntry]);

  return {
    selected,
    setSelected,
    selectAnchorRef,
    selectRow,
    selectAllState,
    toggleSelectAll,
  };
}
