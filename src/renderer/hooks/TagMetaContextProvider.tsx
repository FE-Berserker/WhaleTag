import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useDispatch, useSelector } from 'react-redux';

import type { DirEntry } from '../../shared/ipc-types';
import type { SidecarMeta } from '../../shared/whale-meta';
import { ipcApi } from '-/services/ipc-api';
import {
  isAnyDateShapeTag,
  isPeriodTag,
  isStaleDateTag,
  smartFunctionalityOfTag,
} from '../../shared/smart-tags';
import { isGeoTag } from '../domain/geo-tag';
import { RootState } from '-/reducers';
import { setTagColors } from '-/reducers/settings';
import { pickTagColor } from '../domain/tag-colors';
import type { TagMetaSaveManyError } from '../domain/list-commands';
import { useCurrentLocationContext } from './CurrentLocationContextProvider';
import { useDirectoryContentContext } from './DirectoryContentContextProvider';
import { getNowSnapshot, subscribeNow } from './useNow';

export interface TagCount {
  tag: string;
  count: number;
}

export type { TagMetaSaveManyError } from '../domain/list-commands';

/**
 * Attempt every sidecar write, patch only successful entries in one batch, and
 * retain partial outcomes on the rejected Error without changing saveMany's
 * contract. No directory rescan is needed: `.whale` watcher events are already
 * suppressed in the main process, and explicit refresh remains available.
 */
export async function saveManyTagSidecars(
  updates: readonly { entry: DirEntry; meta: SidecarMeta }[],
  writeSidecar: (path: string, meta: SidecarMeta) => Promise<void>,
  applyUpdates: (
    updates: readonly { entry: DirEntry; meta: SidecarMeta }[]
  ) => void | Promise<void>
): Promise<void> {
  const results = await Promise.allSettled(
    updates.map((update) => writeSidecar(update.entry.path, update.meta))
  );
  const successful: { entry: DirEntry; meta: SidecarMeta }[] = [];
  const errors: string[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      successful.push(updates[index]);
      return;
    }
    const reason = result.reason;
    errors.push(
      `${updates[index].entry.name}: ${reason instanceof Error ? reason.message : String(reason)}`
    );
  });
  try {
    if (successful.length > 0) await applyUpdates(successful);
  } catch (error) {
    if (errors.length === 0) throw error;
    // Preserve write and reconciliation failures; Error.message is
    // display-bounded, while errors retains every structured detail.
    errors.push(error instanceof Error ? error.message : String(error));
  }
  if (errors.length > 0) {
    const message = errors.length > 3
      ? `${errors.slice(0, 3).join('; ')}; …`
      : errors.join('; ');
    const failure = new Error(message) as TagMetaSaveManyError;
    failure.name = 'TagMetaSaveManyError';
    failure.updatedCount = successful.length;
    failure.errors = errors;
    throw failure;
  }
}

export interface TagMetaContextValue {
  /** All tags in the current directory with counts (desc by count). */
  allTags: TagCount[];
  activeTag: string | null;
  setActiveTag: (tag: string | null) => void;
  /** Writes a file's sidecar and patches its path-keyed metadata in place. */
  save: (entry: DirEntry, meta: SidecarMeta) => Promise<void>;
  /**
   * Writes each entry's OWN sidecar in one batch. Each file may carry different
   * tags/description, so callers pass one {entry, meta} pair per file — never a
   * single shared meta (that would clobber every file's existing tags).
   */
  saveMany: (updates: { entry: DirEntry; meta: SidecarMeta }[]) => Promise<void>;
}

const TagMetaContext = createContext<TagMetaContextValue | null>(null);

export function useTagMetaContext(): TagMetaContextValue {
  const ctx = useContext(TagMetaContext);
  if (!ctx) {
    throw new Error(
      'useTagMetaContext must be used within TagMetaContextProvider'
    );
  }
  return ctx;
}

/**
 * Loads `.whale/<file>.json` sidecars for the current directory and merges them
 * with filename-embedded tags. Exposes the merged tag view, a tag-with-count
 * list (for the TagLibrary), the active filter tag, and save().
 *
 * Must sit below CurrentLocationContextProvider and DirectoryContentContextProvider.
 */
export function TagMetaContextProvider({ children }: { children: ReactNode }) {
  // H.24 R1/R2: tagsByName/descByName/geoByName are now owned by
  // DirectoryContentContext (path-keyed, single source of truth). This
  // provider only owns the meta layer: active filter tag + sidecar writes.
  const { tagsByName, applySidecarUpdates } = useDirectoryContentContext();
  const { currentDirectoryPath } = useCurrentLocationContext();
  // Date-shaped tags are the only metadata that changes with time. Keep the
  // shared minute ticker off entirely for ordinary/period-only directories.
  const needsNow = useMemo(() => {
    for (const tags of tagsByName.values()) {
      for (const tag of tags) {
        if (isAnyDateShapeTag(tag)) return true;
      }
    }
    return false;
  }, [tagsByName]);
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    if (!needsNow) {
      // A later date-tag transition must not briefly reuse a stale snapshot.
      setNow(null);
      return undefined;
    }
    const unsubscribe = subscribeNow(() => setNow(getNowSnapshot()));
    // Subscribe first: starting the shared timer also refreshes its snapshot.
    setNow(getNowSnapshot());
    return unsubscribe;
  }, [needsNow]);
  const dispatch = useDispatch();
  const tagColors = useSelector(
    (s: RootState) => s.settings?.tagColors ?? {}
  );
  const [activeTag, setActiveTag] = useState<string | null>(null);

  // Reset the filter when navigating to another directory.
  useEffect(() => {
    setActiveTag(null);
  }, [currentDirectoryPath]);

  const allTags = useMemo(() => {
    const effectiveNow = now ?? new Date();
    const counts = new Map<string, number>();
    for (const tags of tagsByName.values()) {
      // Track whether THIS file contributed to the period: / date: folds
      // (each file counts +1 per fold, not per tag — see docs/03-tagging.md
      // §5 + §8).
      let fileHasPeriod = false;
      let fileHasStaleDate = false;
      for (const tag of tags) {
        // Fold all geo coordinate tags (geo:lat,lng) into a single "geo:"
        // entry so the library shows one "location" row instead of one row
        // per coordinate — mirroring how smart-tag variants are folded.
        if (isGeoTag(tag)) {
          counts.set('geo:', (counts.get('geo:') ?? 0) + 1);
          continue;
        }
        // Period tags form their own fold ("period:") — independent family
        // from smart dates. Mark the file as having at least one; the actual
        // count for "period:" is set below by counting files (not tags).
        if (isPeriodTag(tag)) {
          fileHasPeriod = true;
          continue;
        }
        // Stale smart date tags (e.g. `today-20251223` when today is past)
        // fold into a single "date:" chip with the text "日期" — captures
        // every historical date stamp regardless of original functionality
        // (today / yesterday / month / year / now / nextWeek).
        if (isStaleDateTag(tag, effectiveNow)) {
          fileHasStaleDate = true;
          continue;
        }
        // Fold active smart-tag variants (today-20260704, today-20260705, …)
        // into a single "smart:<fn>" entry so the library isn't flooded with
        // one row per timestamp. Stale variants were handled above and never
        // reach this branch.
        const fn = smartFunctionalityOfTag(tag, effectiveNow);
        const key = fn ? `smart:${fn}` : tag;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (fileHasPeriod) {
        counts.set('period:', (counts.get('period:') ?? 0) + 1);
      }
      if (fileHasStaleDate) {
        counts.set('date:', (counts.get('date:') ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort(
        (a, b) => b.count - a.count || a.tag.localeCompare(b.tag)
      );
  }, [tagsByName, now]);

  // Auto-assign colors to newly seen tags (least-used palette color first).
  // Batch into ONE dispatch so a freshly-opened directory with many uncolored
  // tags doesn't fire N separate actions (each a sync persist write).
  // Accumulating into a local map also gives each new tag a DISTINCT color —
  // the stale-closure tagColors would otherwise hand them all the same
  // "least used" palette slot.
  useEffect(() => {
    const additions: Record<string, string> = {};
    const acc = { ...tagColors };
    for (const { tag } of allTags) {
      // `tag in acc` (not `!acc[tag]`): a cleared tag keeps an empty-string
      // marker so the user's explicit "no color" is not overwritten here.
      if (!(tag in acc)) {
        const color = pickTagColor(tag, acc);
        additions[tag] = color;
        acc[tag] = color;
      }
    }
    if (Object.keys(additions).length > 0) dispatch(setTagColors(additions));
  }, [allTags, tagColors, dispatch]);

  // Disk writes patch only their successful paths. Navigation and the existing
  // refresh action still re-read everything; `.whale` self-echo is filtered by
  // the main watcher, so no second refresh is needed after a tag save.

  const save = useCallback(
    async (entry: DirEntry, meta: SidecarMeta) => {
      await ipcApi.writeSidecar(entry.path, meta);
      applySidecarUpdates([{ path: entry.path, meta }]);
    },
    [applySidecarUpdates]
  );

  const saveMany = useCallback(
    async (updates: { entry: DirEntry; meta: SidecarMeta }[]) => {
      await saveManyTagSidecars(
        updates,
        (path, meta) => ipcApi.writeSidecar(path, meta),
        (successful) => {
          applySidecarUpdates(
            successful.map(({ entry, meta }) => ({ path: entry.path, meta }))
          );
        }
      );
    },
    [applySidecarUpdates]
  );

  const value = useMemo(
    () => ({
      allTags,
      activeTag,
      setActiveTag,
      save,
      saveMany,
    }),
    [allTags, activeTag, save, saveMany]
  );

  return (
    <TagMetaContext.Provider value={value}>{children}</TagMetaContext.Provider>
  );
}
