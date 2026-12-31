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
import { useDispatch, useSelector } from 'react-redux';

import type {
  CollectionTagEdit, CollectionTagResult, DirEntry, TagEdit, TagEditResult,
} from '../../shared/ipc-types';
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
import { markMilestone, setTagColors } from '-/reducers/settings';
import { missingTagColors } from '../domain/tag-colors';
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
 * Diff against the same render that produced the edit. Never write back the
 * caller's copy of unrelated fields. Main returns the tags it actually saved,
 * including concurrent additions the renderer has never seen.
 */
export async function saveManyTagSidecars(
  updates: readonly { entry: DirEntry; meta: SidecarMeta }[],
  tagsByName: ReadonlyMap<string, string[]>,
  writeBatch: (edits: TagEdit[]) => Promise<TagEditResult[]>,
  applyUpdates: (
    updates: readonly { entry: DirEntry; meta: SidecarMeta }[]
  ) => void | Promise<void>
): Promise<void> {
  if (!updates.length) return;
  const edits = updates.map(({ entry, meta }) => {
    if (!meta.tags) throw new Error('Missing tags for tag edit');
    const before = new Set(tagsByName.get(entry.path));
    const after = new Set(meta.tags);
    return {
      filePath: entry.path,
      add: [...after].filter((tag) => !before.has(tag)),
      remove: [...before].filter((tag) => !after.has(tag)),
    };
  });
  let results: TagEditResult[];
  try {
    results = await writeBatch(edits);
    if (results.length !== updates.length) throw new Error('Incomplete tag edit results');
  } catch (error) {
    // A transport failure leaves no confirmed writes for the local mirror.
    const message = error instanceof Error ? error.message : String(error);
    results = edits.map(() => ({ error: message }));
  }
  const successful: { entry: DirEntry; meta: SidecarMeta }[] = [];
  const errors: string[] = [];
  results.forEach((result, index) => {
    const { entry } = updates[index];
    if ('tags' in result) {
      successful.push({ entry, meta: { tags: result.tags } });
    } else {
      errors.push(`${entry.name}: ${result.error}`);
    }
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
  /** Saves a tag change, or a separate description patch when tags are absent. */
  save: (entry: DirEntry, meta: SidecarMeta) => Promise<void>;
  /**
   * Saves the change to each entry's tags in one batch. Description snapshots
   * accompanying tag edits are ignored.
   */
  saveMany: (updates: { entry: DirEntry; meta: SidecarMeta }[]) => Promise<void>;
  saveCollection: (rootPath: string, edits: CollectionTagEdit[], operationId: string) => Promise<CollectionTagResult[]>;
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
 * Exposes counts for the merged tag view, the active filter and sidecar writes.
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
    const seen = new Set<string>();
    for (const tags of tagsByName.values()) {
      for (const tag of tags) {
        if (seen.has(tag)) continue;
        if (isAnyDateShapeTag(tag)) return true;
        seen.add(tag);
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
    // Classify each distinct tag once per clock snapshot. Use sentinels,
    // since a literal "period:" or "date:" is itself a valid user tag.
    const period = Symbol();
    const staleDate = Symbol();
    type Fold = string | typeof period | typeof staleDate;
    const folds = new Map<string, Fold>();
    function classify(tag: string): Fold {
      if (isGeoTag(tag)) return 'geo:';
      if (isPeriodTag(tag)) return period;
      if (isStaleDateTag(tag, effectiveNow)) return staleDate;
      const fn = smartFunctionalityOfTag(tag, effectiveNow);
      return fn ? `smart:${fn}` : tag;
    }
    for (const tags of tagsByName.values()) {
      // Periods and stale dates count files. Other folds count occurrences.
      let fileHasPeriod = false;
      let fileHasStaleDate = false;
      for (const tag of tags) {
        let key = folds.get(tag);
        if (key === undefined) {
          key = classify(tag);
          folds.set(tag, key);
        }
        if (key === period) fileHasPeriod = true;
        else if (key === staleDate) fileHasStaleDate = true;
        else counts.set(key, (counts.get(key) ?? 0) + 1);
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

  // One palette pass and at most one dispatch for a newly opened directory.
  useEffect(() => {
    const additions = missingTagColors(allTags, tagColors);
    if (Object.keys(additions).length > 0) dispatch(setTagColors(additions));
  }, [allTags, tagColors, dispatch]);

  // Disk writes patch only their successful paths. Navigation and the existing
  // refresh action still re-read everything; `.whale` self-echo is filtered by
  // the main watcher, so no second refresh is needed after a tag save.

  const stages = useSelector((s: RootState) => s.workflow?.stages);
  const workflowValues = useMemo(
    () => (stages ?? []).map((stage) => stage.value),
    [stages]
  );
  // A slower batch can finish indexing after a later edit. Order responses
  // for overlapping paths only, including single-file writes.
  const pendingWrites = useRef(new Map<string, Promise<unknown>>());
  const enqueue = useCallback(
    async <T,>(paths: string[], write: () => Promise<T>) => {
      const pending = pendingWrites.current;
      const waiting = new Set<Promise<unknown>>();
      for (const path of paths) {
        const previous = pending.get(path);
        if (previous) waiting.add(previous);
      }
      const task = waiting.size ? Promise.allSettled(waiting).then(write) : write();
      for (const path of paths) pending.set(path, task);
      try {
        return await task;
      } finally {
        for (const path of paths) {
          if (pending.get(path) === task) pending.delete(path);
        }
      }
    },
    []
  );

  const saveMany = useCallback(
    (updates: { entry: DirEntry; meta: SidecarMeta }[]) =>
      enqueue(updates.map(({ entry }) => entry.path), () => saveManyTagSidecars(
        updates,
        tagsByName,
        (edits) => ipcApi.editTags(edits, workflowValues),
        (successful) => {
          applySidecarUpdates(
            successful.map(({ entry, meta }) => ({ path: entry.path, meta }))
          );
          // Getting-started checklist (docs/10 §18): only a tag that main
          // actually saved counts, never an attempt that failed.
          if (successful.some(({ meta }) => (meta.tags?.length ?? 0) > 0)) {
            dispatch(markMilestone('tag-file'));
          }
        }
      )),
    [dispatch, enqueue, tagsByName, workflowValues, applySidecarUpdates]
  );

  // Collections span directories. Use their index snapshots, never the
  // current folder's tag map, and share the queue with ordinary edits.
  const saveCollection = useCallback(
    (rootPath: string, edits: CollectionTagEdit[], operationId: string) => {
      const paths = edits.map((edit) => edit.filePath);
      return enqueue(paths, async () => {
        const results = await ipcApi.editCollectionTags(rootPath, edits, workflowValues, operationId);
        const expected = new Set(paths);
        const updates = results.flatMap((result) =>
          expected.has(result.filePath) && 'tags' in result
            ? [{ path: result.filePath, meta: { tags: result.tags } }] : []
        );
        if (updates.length) applySidecarUpdates(updates);
        if (updates.some(({ meta }) => (meta.tags?.length ?? 0) > 0)) {
          dispatch(markMilestone('tag-file'));
        }
        return results;
      });
    },
    [dispatch, enqueue, workflowValues, applySidecarUpdates]
  );

  const save = useCallback(
    async (entry: DirEntry, meta: SidecarMeta) => {
      if (meta.tags) return saveMany([{ entry, meta }]);
      await ipcApi.writeSidecar(entry.path, meta);
      applySidecarUpdates([{ path: entry.path, meta }]);
    },
    [applySidecarUpdates, saveMany]
  );

  const value = useMemo(
    () => ({
      allTags,
      activeTag,
      setActiveTag,
      save,
      saveMany,
      saveCollection,
    }),
    [allTags, activeTag, save, saveMany, saveCollection]
  );

  return (
    <TagMetaContext.Provider value={value}>{children}</TagMetaContext.Provider>
  );
}
