import { useEffect, useRef, type RefObject } from 'react';
import type { TFunction } from 'i18next';
import type { DirEntry } from '../../../shared/ipc-types';
import type { ViewMode } from '../../../shared/whale-meta';
import { foldPath } from '../../../shared/path-fold';
import { basename, CASE_INSENSITIVE_FS } from '-/services/path-util';
import type { FileListSelection } from './useFileListSelection';
import type { ShowNotice } from './useFileListNotice';

interface RevealOptions {
  reveal?: { path: string };
  loading: boolean;
  error: string | null;
  entries: DirEntry[];
  entryIndex: (path: string) => number;
  truncated: boolean;
  viewMode: ViewMode;
  focusIndex: number | null;
  selectRow: FileListSelection['selectRow'];
  scrollToIndex: (index: number) => void;
  containerRef: RefObject<HTMLDivElement | null>;
  showNotice: ShowNotice;
  t: TFunction;
}

function pathKey(path: string): string {
  return foldPath(path.replace(/\\/g, '/'), CASE_INSENSITIVE_FS);
}

/** Resolve once, after listing and tag filters have settled. A new click on
 * the same result has a new identity, a watcher reload does not. */
export function useSearchResultReveal({
  reveal, loading, error, entries, entryIndex, truncated, viewMode, focusIndex,
  selectRow, scrollToIndex, containerRef, showNotice, t,
}: RevealOptions): void {
  const handled = useRef<RevealOptions['reveal']>();
  useEffect(() => {
    if (!reveal || loading || handled.current === reveal) return;
    handled.current = reveal;
    const { path } = reveal;
    let index = entryIndex(path);
    let filtered = false;
    if (index < 0) {
      // The index may use a different separator or drive-letter case.
      const key = pathKey(path);
      const entry = entries.find((e) => pathKey(e.path) === key);
      if (entry) {
        index = entryIndex(entry.path);
        filtered = index < 0;
      }
    }
    if (!error && index >= 0 && (viewMode === 'list' || viewMode === 'grid')) {
      selectRow(index, { shift: false, toggle: false });
      // The normal focus effect handles a changed index. Repeated hits must
      // also bring a row back after the user has scrolled away.
      if (focusIndex === index) scrollToIndex(index);
      const container = containerRef.current;
      const row = focusIndex === index
        ? container?.querySelector<HTMLElement>('[data-focused="true"]') : null;
      (row ?? container)?.focus({ preventScroll: true });
      return;
    }
    const message = filtered ? 'searchHitFiltered'
      : index >= 0 && !error ? 'searchHitOtherView'
      : truncated ? 'searchHitTruncated' : 'searchHitMissing';
    showNotice(t(message, { name: basename(path) }), 'warning', { revealPath: path });
  }, [reveal, loading, error, entries, entryIndex, truncated, viewMode, focusIndex,
    selectRow, scrollToIndex, containerRef, showNotice, t]);
}
