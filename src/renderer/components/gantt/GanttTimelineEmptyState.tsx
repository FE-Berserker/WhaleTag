import { Box, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

export interface GanttTimelineEmptyStateProps {
  /** The drop-target connector: the empty timeline still takes drops. */
  dropRef: (node: HTMLDivElement | null) => void;
  /** True iff the timeline is empty but Triage still has cards. */
  hasTriageHint?: boolean;
  t: TFunction;
}

/** The scroller while nothing is scheduled (P0 #3). */
export function GanttTimelineEmptyState({
  dropRef,
  hasTriageHint,
  t,
}: GanttTimelineEmptyStateProps) {
  return (
    <Box
      data-testid="gantt-scroll"
      ref={(node: HTMLDivElement | null) => { dropRef(node); }}
      sx={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        bgcolor: 'background.default',
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* P0 #3: empty-state with vs without Triage. The "with Triage"
          branch tells the user the next concrete action — drag a card
          onto the timeline — which is far more useful than the bare
          "no tasks" message. */}
      <Typography
        variant="body2"
        color="text.secondary"
        data-testid={
          hasTriageHint ? 'gantt-empty-with-triage' : 'gantt-empty-no-triage'
        }
      >
        {hasTriageHint ? t('ganttNoTasksHint') : t('ganttNoTasks')}
      </Typography>
    </Box>
  );
}
