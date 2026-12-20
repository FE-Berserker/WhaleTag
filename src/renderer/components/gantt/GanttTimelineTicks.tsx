import { Box } from '@mui/material';

import { THUMB_COL_WIDTH, TICK_HEIGHT, TODAY_LINE_COLOR } from './timelineLayout';
import type { Tick } from './timelineTicks';

export interface GanttTimelineTicksProps {
  ticks: Tick[];
  /** Pixel offset of today from the chart's day 0. */
  todayX: number;
}

/** The tick row (day / week / month labels) and the today line. */
export function GanttTimelineTicks({ ticks, todayX }: GanttTimelineTicksProps) {
  return (
    <>
      {/* Tick row — day/week/month labels. Absolute inside the chart
          so it scrolls horizontally with the bars. */}
      <Box
        data-testid="gantt-ticks"
        sx={{
          position: 'sticky',
          top: 0,
          left: 0,
          zIndex: 3,
          height: TICK_HEIGHT,
          bgcolor: 'background.paper',
          borderBottom: 1,
          borderColor: 'divider',
          ml: `${THUMB_COL_WIDTH}px`,
        }}
      >
        {ticks.map((tick, i) => (
          <Box
            key={`${tick.key}-${i}`}
            data-testid={`gantt-tick-${tick.key}`}
            sx={{
              position: 'absolute',
              left: tick.offsetPx,
              top: 0,
              height: '100%',
              px: 0.5,
              borderLeft: 1,
              borderColor: 'divider',
              fontSize: 11,
              color: 'text.secondary',
              whiteSpace: 'nowrap',
              userSelect: 'none',
            }}
          >
            {tick.label}
          </Box>
        ))}
      </Box>

      {/* Today marker — sits between the ticks row and the rows so it
          visually crosses the row backgrounds. zIndex 2 — above rows
          so it's visible while bar colors don't fight it. */}
      <Box
        data-testid="gantt-today-line"
        aria-hidden
        sx={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: THUMB_COL_WIDTH + todayX,
          width: 2,
          bgcolor: TODAY_LINE_COLOR,
          pointerEvents: 'none',
          zIndex: 3,
        }}
      />
    </>
  );
}
