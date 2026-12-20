/**
 * The three callbacks the view hands to `GanttTimeline`: dropping an
 * unscheduled file on a day, committing a drag / resize, and the
 * single-click that pops the shared PeriodTagDialog.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28).
 */
import {
  useCallback,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  entryPeriod,
  periodTagFromRange,
  type GanttPeriod,
} from '../../domain/gantt';
import type { FileCellData } from '-/components/file-cell';
import { usePeriodTagDialog } from '../PeriodTagDialog';

export interface UseGanttTimelineActionsResult {
  /** Drop target for unscheduled files: GanttTimeline resolves the drag
   *  item to DirEntry[] + a dayKey under the cursor; we translate it to a
   *  1-day period (startKey=endKey=dayKey) and route through
   *  `data.onSetEntryDateTag` so the exclusion family rule (one period per
   *  file) and any sidecar persistence run as usual. `dayKey === null`
   *  (cursor over the thumb column or past the chart's right edge) is a
   *  no-op. */
  handleDropEntry: (entry: DirEntry, dayKey: string | null) => void;
  /** Commits a drag-to-move / drag-to-resize as the entry's new period. */
  handleCommit: (entry: DirEntry, next: GanttPeriod) => void;
  /** Single-click on a taskbar — opens the PeriodTagDialog with the
   *  entry's current period pre-filled, anchored to the click point. */
  handleClickPeriod: (entry: DirEntry, e: ReactPointerEvent) => void;
}

export function useGanttTimelineActions(
  data: FileCellData,
  readOnly: boolean,
  tagsByName: FileCellData['tagsByName']
): UseGanttTimelineActionsResult {
  // P1-5 (perf audit): stable GanttTimeline-bound handlers so memo'd
  // <GanttRow> children bail out on menu / notice state changes. Both depend
  // only on stable inputs (readOnly primitive + cellData's onSetEntryDateTag,
  // itself a FileList useCallback), so they never re-create.
  const handleDropEntry = useCallback(
    (entry: DirEntry, dayKey: string | null) => {
      if (!dayKey) return;
      if (readOnly) return;
      if (!data.onSetEntryDateTag) return;
      const tag = periodTagFromRange({ startKey: dayKey, endKey: dayKey });
      data.onSetEntryDateTag(entry, tag);
    },
    [readOnly, data]
  );

  const handleCommit = useCallback(
    (entry: DirEntry, next: GanttPeriod) => {
      const tag = periodTagFromRange(next);
      data.onSetEntryDateTag?.(entry, tag);
    },
    [data]
  );

  // ── Single-click on a taskbar pops the shared PeriodTagDialog, with
  // the entry's current period pre-filled AND anchored to the click
  // point so the dialog appears where the user clicked (instead of the
  // MUI default — centered, often at the very top of the viewport,
  // which feels disconnected from the bar they just clicked). Same
  // dialog the right-click menu's "Set period" item uses (see
  // GanttEntryMenu.openPeriod) — reusing it keeps a single source of
  // truth for date-tag editing and the exclusion family rule in
  // useListCommands runs as usual on commit.
  //
  // We keep `periodTargetsRef` so the onConfirm closure (defined inside the
  // openDialog call) doesn't capture a stale `entry` if the user
  // opens the dialog, leaves it open, then re-opens for a different
  // entry — the ref is re-pointed at every open so the latest targets
  // win. Same pattern GanttEntryMenu uses.
  const { openDialog: openPeriodDialog } = usePeriodTagDialog();
  const periodTargetsRef = useRef<DirEntry[] | null>(null);
  const handleClickPeriod = useCallback(
    (entry: DirEntry, e: ReactPointerEvent) => {
      if (readOnly) return;
      if (!data.onSetEntryDateTag) return;
      const period = entryPeriod(entry, tagsByName);
      if (!period) return;
      periodTargetsRef.current = [entry];
      openPeriodDialog({
        defaultStart: period.startKey,
        defaultEnd: period.endKey,
        // Anchor near the cursor: a small offset to the right + down so
        // the dialog doesn't sit under the cursor (which would hide
        // the start input on first paint). The dialog clamps itself to
        // the viewport in PeriodTagDialog so off-screen anchors still
        // produce a visible popup.
        anchorPosition: { top: e.clientY + 8, left: e.clientX + 8 },
        onConfirm: (compactPeriod) => {
          const targets = periodTargetsRef.current;
          periodTargetsRef.current = null;
          if (!targets) return;
          for (const t of targets) data.onSetEntryDateTag?.(t, compactPeriod);
        },
      });
    },
    [readOnly, tagsByName, data, openPeriodDialog]
  );

  return { handleDropEntry, handleCommit, handleClickPeriod };
}
