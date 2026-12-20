import { Box, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import { ROW_HEIGHT, TICK_HEIGHT } from './timelineLayout';

export interface GanttTimelineHiddenLanePlaceholderProps {
  /** Number of lanes whose rows were all filtered out; 0 renders nothing. */
  hiddenLaneCount: number;
  /** The full flattened row list: the placeholder sits below its last row. */
  displayRows: readonly unknown[];
  /** The render window; the placeholder is only mounted inside it. */
  renderRangeV2: { firstRow: number; lastRow: number };
  t: TFunction;
}

/** The collapsed "<N> stages hidden" row below the chart (P0 #1). */
export function GanttTimelineHiddenLanePlaceholder({
  hiddenLaneCount,
  displayRows,
  renderRangeV2,
  t,
}: GanttTimelineHiddenLanePlaceholderProps) {
  return (
    <>
      {/* Hidden-lane placeholder (P0 #1 + P0 #5/#6): when at least
          one lane's rows are all filtered out, render a single
          collapsed row below the chart saying "<N> stages hidden".
          Keeps the user oriented ("those lanes still exist, just
          narrowed"). Only shown when the user has actively narrowed
          — see `hiddenLaneCount`'s guard in `useTimelineLanes`. */}
      {hiddenLaneCount > 0
        ? (() => {
            const placeholderIdx = displayRows.length;
            // Only render when the placeholder is within the
            // windowed slice (cheap optimization for big dirs).
            if (
              placeholderIdx < renderRangeV2.firstRow ||
              placeholderIdx >= renderRangeV2.lastRow
            ) {
              return null;
            }
            const top = TICK_HEIGHT + placeholderIdx * ROW_HEIGHT;
            return (
              <Box
                data-testid="gantt-hidden-lane-placeholder"
                sx={{
                  position: 'absolute',
                  top,
                  left: 0,
                  right: 0,
                  height: ROW_HEIGHT,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  bgcolor: 'action.hover',
                  color: 'text.secondary',
                  borderTop: 1,
                  borderColor: 'divider',
                  borderBottom: 1,
                  pointerEvents: 'none',
                }}
              >
                <Typography variant="caption">
                  {t('ganttLaneHidden', { count: hiddenLaneCount })}
                </Typography>
              </Box>
            );
          })()
        : null}
    </>
  );
}
