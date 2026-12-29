import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AdvancedSearchPage, IndexEntry } from '../../../shared/ipc-types';
import type { SmartCollection } from '-/reducers/savedsearches';
import { ipcApi } from '-/services/ipc-api';
import { errorMessage } from '-/services/errors';

type PageState = {
  page: AdvancedSearchPage | null;
  phase: 'loading' | 'ready' | 'missing' | 'unavailable' | 'changed' | 'failed';
  error?: string;
};

// An index can be copied from another machine. Reject malformed paths before
// joining them to the root for thumbnail requests or folder navigation.
function validPath(entry: IndexEntry): boolean {
  const p = entry.path;
  if (typeof p !== 'string' || /^(?:[a-z]:|[\\/])/i.test(p) || p.includes('\0')) return false;
  const segments = p.split(/[\\/]/);
  return segments[segments.length - 1] === entry.name &&
    segments.every((s) => !!s && s !== '.' && s !== '..');
}

const initial: PageState = { phase: 'loading', page: null };

/** The view is a projection of one ordered result set. Changing its sort
 * starts a new cursor chain; switching the projection must not do so. */
export function useCollectionPage({ rootPath, query, sort }: SmartCollection, readOnly = false) {
  const [state, setState] = useState<PageState>(initial);
  const pending = useRef<object | null>(null);
  const request = useCallback(async (previous: AdvancedSearchPage | null, restoreCount = 0) => {
    if (pending.current) return;
    const token = {};
    pending.current = token;
    setState({ phase: 'loading', page: previous });
    let page = previous;
    try {
      // The sidebar checked the root at open time. It may disappear between
      // pages, and a missing index must not be created by an attempted read.
      const available = await ipcApi.checkLocationRoot(rootPath);
      if (pending.current !== token) return;
      if (!available) {
        setState({ phase: 'unavailable', page: null });
        return;
      }
      const status = await ipcApi.indexStatus(rootPath);
      if (pending.current !== token) return;
      if (status.error) throw new Error(status.error);
      if (!status.exists) {
        setState({ phase: 'missing', page: null });
        return;
      }
      // A commit retires every old cursor. Rebuild the loaded prefix against
      // the new index, including later pages where a failed item may reside.
      const entries = previous?.entries.slice() ?? [];
      let repairs = 0;
      do {
        const next: AdvancedSearchPage = await ipcApi.advancedIndexPage(
          rootPath, query, page?.nextCursor ?? undefined, sort, !readOnly
        );
        if (pending.current !== token) return;
        if (next.indexChanged) {
          // An upgrade on a later page can move rows across the page boundary.
          // Read the entire prefix with new cursors, never append stale rows.
          // Bound restarts even if files keep changing during that read.
          if (next.repairedPageSize && repairs++ < 2) {
            restoreCount = Math.max(restoreCount, entries.length + next.repairedPageSize);
            entries.length = 0;
            page = null;
            setState({ phase: 'loading', page: null });
            continue;
          }
          setState({ phase: 'changed', page: null });
          return;
        }
        if (!next.entries.every(validPath)) {
          setState({ phase: 'unavailable', page: null });
          return;
        }
        entries.push(...next.entries);
        page = { ...next, entries };
      } while (!page || (page.nextCursor && entries.length < restoreCount));
      setState({ phase: 'ready', page });
    } catch (error) {
      if (pending.current === token) {
        setState({ phase: 'failed', page, error: errorMessage(error) });
      }
    } finally {
      if (pending.current === token) pending.current = null;
    }
  }, [rootPath, query, sort, readOnly]);

  useLayoutEffect(() => {
    void request(null);
    return () => { pending.current = null; };
  }, [request]);

  return {
    ...state,
    refresh: () => { void request(null); },
    reloadLoaded: () => {
      // A startup verification can supersede even the first pending read.
      pending.current = null;
      void request(null, state.page?.entries.length);
    },
    loadMore: () => { if (state.page?.nextCursor) void request(state.page); },
  };
}
