import { Box, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import { tagDisplayLabel } from '-/services/tag-display';
import type { groupRowsByWorkflow } from '../../domain/gantt';

import { ROW_HEIGHT, THUMB_COL_WIDTH, TICK_HEIGHT } from './timelineLayout';
import type { DisplayRow } from './useTimelineLanes';

export interface GanttTimelineLaneHeadersProps {
  /** The rows in the render window, in order. */
  visibleScheduled: DisplayRow[];
  /** The window `visibleScheduled` was sliced from. */
  renderRangeV2: { firstRow: number; lastRow: number };
  /** The full flattened list (the hook looks one row above the window). */
  displayRows: DisplayRow[];
  swimLanes: ReturnType<typeof groupRowsByWorkflow>;
  /** Stage value → lane tint; `null` is the "no stage" lane. */
  stageColors: Map<string | null, string | undefined>;
  t: TFunction;
}

/** The thin labelled strip at the top of every swim lane. */
export function GanttTimelineLaneHeaders({
  visibleScheduled,
  renderRangeV2,
  displayRows,
  swimLanes,
  stageColors,
  t,
}: GanttTimelineLaneHeadersProps) {
  return (
    <>
      {/* Swim-lane headers (P0 #1): a thin label strip rendered at
          the TOP of EVERY lane (including the first — without that
          fix the user only saw headers for lanes 2+, not lane 0).
          Occupies the 18 px between the previous lane's last row
          (or the tick row, for the first lane) and this lane's
          first row — no overlap with row content. The 1px top
          border doubles as the lane separator. Layout:
            top    = TICK_HEIGHT + i*ROW_HEIGHT - 18
            height = 18
            so the bottom edge sits exactly at the row's top edge.
          Pl = THUMB_COL_WIDTH + 8 so the chip + label start past
          the sticky thumb column. */}
      {visibleScheduled.map((displayRow, sliceIdx) => {
        const i = renderRangeV2.firstRow + sliceIdx;
        // Mark the FIRST visible row as a lane start too — without
        // this the first lane never gets a header (since the
        // boundary set only records "index where laneIndex
        // CHANGES", which can't fire at index 0).
        const prevVisibleIdx = i - 1;
        const isLaneStart =
          prevVisibleIdx < 0 ||
          displayRows[prevVisibleIdx]?.laneIndex !== displayRow.laneIndex;
        if (!isLaneStart) return null;
        const laneValue = swimLanes[displayRow.laneIndex]?.value ?? null;
        const laneColor = stageColors.get(laneValue);
        const laneLabel = laneValue
          ? tagDisplayLabel(laneValue, t)
          : t('ganttNoStageLane');
        return (
          <Box
            key={`lane-divider-${i}`}
            data-testid={`gantt-lane-divider-${displayRow.laneIndex}`}
            sx={{
              position: 'absolute',
              top: TICK_HEIGHT + i * ROW_HEIGHT - 18,
              left: 0,
              right: 0,
              height: 18,
              bgcolor: 'background.paper',
              borderTop: 1,
              borderColor: 'divider',
              zIndex: 2,
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              pl: `${THUMB_COL_WIDTH + 8}px`,
              pr: 1,
              gap: 1,
            }}
          >
            {/* Stage color chip — same color the rows are tinted
                with, so the user can map "lane name → row color"
                at a glance. */}
            <Box
              data-testid={`gantt-lane-chip-${displayRow.laneIndex}`}
              sx={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                bgcolor: laneColor ?? 'text.disabled',
                flexShrink: 0,
              }}
            />
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
                fontWeight: 600,
                fontSize: 11,
                lineHeight: 1,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {laneLabel}
            </Typography>
          </Box>
        );
      })}
    </>
  );
}
