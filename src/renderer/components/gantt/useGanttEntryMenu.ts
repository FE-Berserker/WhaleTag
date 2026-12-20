/**
 * State behind the Gantt right-click menu: the cursor-anchored context,
 * the selection-aware source list, the right-clicked entry's tags and the
 * "a source is filtered out" gate that disables the menu's write actions.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28).
 */
import { useCallback, useMemo, useState } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import type { GanttEntryContext } from '../GanttEntryMenu';

export interface UseGanttEntryMenuResult {
  /** Cursor-anchored menu state; `null` = closed. */
  ctx: GanttEntryContext | null;
  /** Stable opener — the memo'd Triage `<EntryCard>` stack and the
   *  GanttRow context-menu closure both hand entries through here, so
   *  neither busts on unrelated GanttView re-renders (P0-4). */
  openMenu: (entry: DirEntry, x: number, y: number) => void;
  closeMenu: () => void;
  /** Source files to act on — when the right-clicked card is part of a
   *  multi-selection, this includes every selected entry. */
  sources: DirEntry[];
  /** Current tags of the right-clicked entry. */
  currentTags: string[];
  /** True iff at least one of the menu's target sources is filtered out
   *  by the workflow/quadrant filters. The menu uses this to disable
   *  write actions — acting on a row the user just hid would be
   *  confusing (silent skip vs. partial apply).
   *
   *  Selection-aware: if the right-clicked entry is part of a multi-
   *  selection that includes a filtered entry, the whole batch is
   *  gated. The alternative (only operate on the non-filtered
   *  subset) is "partial apply" semantics that are harder to reason
   *  about for the user — and not what's documented in §9. */
  hasFilteredSource: boolean;
  onMoreFileActions: (entry: DirEntry, x: number, y: number) => void;
}

/** Selection-aware source list for the menu: the whole multi-selection
 *  when the right-clicked entry is part of one (in `entries` order), else
 *  the single entry. */
export function menuSourceEntries(
  entry: DirEntry,
  selectedPaths: ReadonlySet<string> | undefined,
  entries: readonly DirEntry[]
): DirEntry[] {
  if (selectedPaths && selectedPaths.has(entry.path)) {
    return entries.filter((e) => selectedPaths.has(e.path));
  }
  return [entry];
}

/** True iff at least one source is filtered out. */
export function menuHasFilteredSource(
  sources: readonly DirEntry[],
  tagsByName: ReadonlyMap<string, string[]>,
  isRowFilteredOut: (tags: readonly string[]) => boolean
): boolean {
  if (sources.length === 0) return false;
  for (const e of sources) {
    const tags = tagsByName.get(e.path) ?? [];
    if (isRowFilteredOut(tags)) return true;
  }
  return false;
}

export function useGanttEntryMenu(
  data: FileCellData,
  isRowFilteredOut: (tags: readonly string[]) => boolean
): UseGanttEntryMenuResult {
  const { entries, tagsByName, selectedPaths } = data;

  const [ctx, setCtx] = useState<GanttEntryContext | null>(null);

  // `setCtx` is a stable useState setter, so this never re-creates.
  const openMenu = useCallback((entry: DirEntry, x: number, y: number) => {
    setCtx({ entry, x, y });
  }, []);
  const closeMenu = useCallback(() => setCtx(null), []);

  const sources = useMemo<DirEntry[]>(
    () => (ctx ? menuSourceEntries(ctx.entry, selectedPaths, entries) : []),
    [ctx, entries, selectedPaths]
  );

  const currentTags = useMemo<string[]>(
    () => (ctx ? tagsByName.get(ctx.entry.path) ?? [] : []),
    [ctx, tagsByName]
  );

  const hasFilteredSource = useMemo(
    () => menuHasFilteredSource(sources, tagsByName, isRowFilteredOut),
    [sources, tagsByName, isRowFilteredOut]
  );

  const onMoreFileActions = useCallback(
    (entry: DirEntry, x: number, y: number) => {
      data.onMoreFileActions?.(entry, x, y);
    },
    [data]
  );

  return {
    ctx,
    openMenu,
    closeMenu,
    sources,
    currentTags,
    hasFilteredSource,
    onMoreFileActions,
  };
}
