import { useMemo } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import { useNowWhen } from '-/hooks/useNow';
import { filterEntriesByTag } from '../../domain/file-list-filter';
import { mediaPlaylist } from '../../domain/gallery';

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
  /** The gallery only exposes images/videos, including those outside the viewport. */
  gallery?: boolean;
}

/**
 * The visible window over the directory entries: the filtered list, gated to
 * the minute tick only under freshness-classifying fold filters, plus the
 * O(1) path → entry / path → index lookups the cells and the perspectives
 * use instead of scanning `visible`.
 */
export type VisibleEntries = ReturnType<typeof useVisibleEntries>;

export function useVisibleEntries({
  entries,
  tagsByName,
  activeTag,
  gallery = false,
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

  const filtered = useMemo(
    () => filterEntriesByTag(entries, tagsByName, activeTag, nowTick),
    [entries, activeTag, tagsByName, nowTick]
  );
  // Most directories are browsed without opening a preview. Only project
  // media on demand, once per filtered list, shared by gallery and lightbox.
  const getMediaEntries = useMemo(() => {
    let playlist: DirEntry[] | undefined;
    return () => (playlist ??= mediaPlaylist(filtered));
  }, [filtered]);
  const visible = gallery ? getMediaEntries() : filtered;

  // Share one path index and avoid building it at all for a plain browsing
  // pass. Drag/drop, selection and reveal resolve against this exact array.
  return useMemo(() => {
    let positions: Map<string, number> | undefined;
    const entryIndex = (path: string) => {
      if (!positions) {
        positions = new Map();
        for (let i = 0; i < visible.length; i++) positions.set(visible[i].path, i);
      }
      return positions.get(path) ?? -1;
    };
    const resolveEntry = (path: string) => visible[entryIndex(path)] as DirEntry | undefined;
    return { visible, resolveEntry, entryIndex, getMediaEntries };
  }, [visible, getMediaEntries]);
}
