import { useCallback, useMemo } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { GanttChartRow, GanttPeriod } from '../../domain/gantt';

import { useGanttKeyboardNavigation } from './useGanttKeyboardNavigation';
import type { DisplayRow } from './useTimelineLanes';

interface TimelineKeyboardOptions {
  scheduled: GanttChartRow[];
  /** Traversal order: the flattened rows (lanes already applied). */
  displayRows: DisplayRow[];
  onClick: (entry: DirEntry, e: React.PointerEvent) => void;
  onCommit: (entry: DirEntry, next: GanttPeriod) => void;
  onJumpToToday: () => void;
  readOnly: boolean;
}

/** Keyboard navigation of the timeline's bars (P0 #4). The hook behind it
 *  owns the focused-bar state and the keydown handler; this wrapper
 *  resolves the paths it reports back to entries for the owner. */
export function useTimelineKeyboard({
  scheduled,
  displayRows,
  onClick,
  onCommit,
  onJumpToToday,
  readOnly,
}: TimelineKeyboardOptions) {
  // P0 #4: keyboard navigation. The hook owns the focused-bar state +
  // the keydown handler; we just thread it down to each bar and attach
  // the handler to the scroller. `displayRows` is the source of truth
  // for traversal order — it already includes the lane grouping from
  // P0 #1, so ↑↓ crosses lanes in the same order the user sees them.
  const entryPaths = useMemo(
    () => displayRows.map((r) => r.chartRow.entry.path),
    [displayRows]
  );
  const getPeriod = useCallback(
    (entryPath: string): GanttPeriod | undefined => {
      const row = scheduled.find((r) => r.entry.path === entryPath);
      return row?.period;
    },
    [scheduled]
  );
  // Space → open the period dialog via the same path as a bar single-
  // click. The hook doesn't know how to build a synthetic PointerEvent
  // for the dialog anchor, so the timeline resolves the path → entry
  // here and forwards to the existing click handler.
  const activateBar = useCallback(
    (entryPath: string) => {
      const row = scheduled.find((r) => r.entry.path === entryPath);
      if (!row) return;
      const fakeEvent = {
        clientX: 0,
        clientY: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as React.PointerEvent;
      onClick(row.entry, fakeEvent);
    },
    [scheduled, onClick]
  );
  // ← → shifts commit through the same `onCommit` path as a drag —
  // resolve entryPath → entry so the view's `onSetEntryDateTag` sees
  // a real DirEntry.
  const commitForPath = useCallback(
    (entryPath: string, next: GanttPeriod) => {
      const row = scheduled.find((r) => r.entry.path === entryPath);
      if (row) onCommit(row.entry, next);
    },
    [scheduled, onCommit]
  );
  const { focusedPath, setFocusedPath, tabIndexFor, onKeyDown: onKeyDownScroller } =
    useGanttKeyboardNavigation({
      paths: entryPaths,
      getPeriod,
      onCommit: commitForPath,
      onActivate: activateBar,
      onJumpToToday,
      readOnly,
    });

  return { focusedPath, setFocusedPath, tabIndexFor, onKeyDown: onKeyDownScroller };
}
