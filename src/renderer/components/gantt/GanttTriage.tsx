/**
 * Triage tray at the bottom of the Gantt view — the entries with no
 * period, as a horizontal-card tray (the pattern Matrix's UntaggedTray
 * uses) that is also the drop target clearing a card's period.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28). Always rendered
 * — a tray that vanishes when empty leaves no drop target to drag a bar
 * back to unscheduled.
 *
 * `data-testid`s preserved: `gantt-triage` (tray root),
 * `gantt-triage-readonly` (lock icon when readOnly).
 */

import { Box, Chip, Tooltip, Typography } from '@mui/material';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import EntryCard from '-/components/EntryCard';

import { useTriageBreathingHint, useTriageDrop } from './useGanttTriage';

export interface GanttTriageProps {
  data: FileCellData;
  /** Entries with no period tag. */
  triage: DirEntry[];
  /** Number of scheduled rows — non-zero suppresses the breathing hint. */
  scheduledCount: number;
  readOnly: boolean;
  t: TFunction;
  /** Opens the shared right-click menu for a card. */
  openEntryMenu: (entry: DirEntry, x: number, y: number) => void;
}

export default function GanttTriage({
  data,
  triage,
  scheduledCount,
  readOnly,
  t,
  openEntryMenu,
}: GanttTriageProps) {
  const { dropRef: triageDropRef, dropActive: triageDropActive } =
    useTriageDrop(data, readOnly);
  const triageBreathing = useTriageBreathingHint(scheduledCount, triage.length);

  return (
    <Box
      ref={triageDropRef}
        data-testid="gantt-triage"
        sx={{
          flexShrink: 0,
          maxHeight: 160,
          display: 'flex',
          flexDirection: 'column',
          borderTop: 1,
          borderColor: 'divider',
          bgcolor: triageDropActive ? 'action.hover' : 'action.selected',
          outline: triageDropActive ? 2 : 0,
          outlineColor: 'primary.main',
          outlineOffset: -2,
          // P0 #3: one-shot per-session breathing outline (3s) when the
          // user first lands on an empty Gantt with triage cards waiting.
          // The keyframes are emitted inline so we don't need a separate
          // stylesheet; MUI's `sx` accepts a `keyframes` object via
          // emotion. The animation self-removes when `triageBreathing`
          // flips back to false.
          ...(triageBreathing
            ? {
                animation: 'whale-gantt-breath 1.2s ease-in-out 0s 3',
                '@keyframes whale-gantt-breath': {
                  '0%, 100%': { outlineColor: 'transparent' },
                  '50%': { outlineColor: 'primary.main' },
                },
              }
            : null),
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            py: 0.75,
            flexShrink: 0,
          }}
        >
          <Typography variant="subtitle2" noWrap sx={{ flex: 1, minWidth: 0 }}>
            {t('ganttNoSchedule')}
          </Typography>
          {readOnly ? (
            <Tooltip title={t('readOnly')}>
              <LockOutlinedIcon
                fontSize="small"
                color="disabled"
                data-testid="gantt-triage-readonly"
              />
            </Tooltip>
          ) : null}
          <Chip label={triage.length} size="small" variant="outlined" />
        </Box>
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            overflowX: 'auto',
            overflowY: 'hidden',
            display: 'flex',
            gap: 1,
            px: 1,
            pb: 1,
            alignItems: 'flex-start',
          }}
        >
          {triage.length === 0 ? (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ px: 0.5, py: 1 }}
            >
              {t('ganttTriageEmpty')}
            </Typography>
          ) : (
            triage.map((entry) => (
              <Box key={entry.path} sx={{ width: 220, flexShrink: 0 }}>
                <EntryCard
                  entry={entry}
                  data={data}
                  renderContextMenu={openEntryMenu}
                />
              </Box>
            ))
          )}
        </Box>
      </Box>
  );
}
