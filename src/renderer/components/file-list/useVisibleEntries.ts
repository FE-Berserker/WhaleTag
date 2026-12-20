import { useCallback, useMemo } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import { useNowWhen } from '-/hooks/useNow';
import { filterEntriesByTag } from '../../domain/file-list-filter';

/**
 * Sentinel for the `visible` memo's `now` dependency: filters that never
 * classify tag freshness (plain tag / `geo:` / `period:`) use this frozen
 * Date so the per-minute `useNow` tick neither recomputes the filter nor
 * re-renders the visible rows (docs/01 §12). Only the `date:` / `smart:*`
 * fold filters see the live tick — their freshness classification genuinely
 * depends on wall-clock boundaries.
 */
const FROZEN_NOW = new Date(0);

export interface UseVisibleEntriesOptions {
  entries: DirEntry[];
  tagsByName: ReadonlyMap<string, readonly string[]>;
  activeTag: string | null;
}

/**
 * The visible window over the directory entries (P2 FileList split — moved
 * verbatim out of `FileList.tsx`): the tag-filtered `visible` list, gated to
 * the minute tick only under freshness-classifying fold filters, plus the
 * O(1) path → entry / path → index lookups the cells and the perspectives
 * use instead of scanning `visible`.
 */
export type VisibleEntries = ReturnType<typeof useVisibleEntries>;

export function useVisibleEntries({
  entries,
  tagsByName,
  activeTag,
}: UseVisibleEntriesOptions) {
  // Phase 3 / §3: freshness classification for the `date:` / `smart:*` fold
  // filters. Refreshes once a minute via the shared useNow hook — but only
  // reaches the `visible` memo when such a filter is active (see `nowTick`).
  // The minute tick only matters while a fold filter classifies tag freshness
  // (`nowTick` below). Otherwise the list does not subscribe at all, so a
  // quiet list no longer re-renders — and re-bundles every row's cell data —
  // once a minute (docs/01 §12).
  const freshnessFilter = activeTag === 'date:' || (activeTag?.startsWith('smart:') ?? false);
  const liveNow = useNowWhen(freshnessFilter);

  // Only the `date:` / `smart:*` fold filters classify tag freshness against
  // wall-clock — gate the memo's `now` dependency on them so the per-minute
  // tick doesn't recompute (and re-render all visible rows) for plain tag /
  // `geo:` / `period:` filters (docs/01 §12).
  const nowTick = freshnessFilter ? liveNow : FROZEN_NOW;

  const visible = useMemo(
    () => filterEntriesByTag(entries, tagsByName, activeTag, nowTick),
    [entries, activeTag, tagsByName, nowTick]
  );

  // P0-4: lookup table for `cellData.resolveEntry` — drop targets use it to
  // turn dragged paths into full DirEntry objects without scanning `visible`
  // per-row. Built once per `visible` change; O(n) one-shot, then O(1) per
  // probe.
  const visibleByPath = useMemo(
    () => new Map(visible.map((e) => [e.path, e])),
    [visible]
  );
  const resolveEntry = useCallback(
    (path: string) => visibleByPath.get(path),
    [visibleByPath]
  );

  // P2-8: same one-shot table for the *index* of a path. `onSelectRow` takes a
  // linear index; the calendar / kanban cards used to recover it with
  // `entries.findIndex(...)` on every click and every Space keypress (O(N) per
  // interaction on large listings). Built with the same pass as `visibleByPath`.
  const indexByPath = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < visible.length; i += 1) map.set(visible[i].path, i);
    return map;
  }, [visible]);
  const entryIndex = useCallback(
    (path: string) => indexByPath.get(path) ?? -1,
    [indexByPath]
  );

  return { visible, resolveEntry, entryIndex };
}
