import { Box, Stack, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { WorkflowStage } from '-/domain/workflow';
import type { TagGroup } from '-/domain/tag-library';
import type { usePeriodTagDialog } from '-/components/PeriodTagDialog';
import InlineTagInput from '-/components/InlineTagInput';
import { QuickAddRows, type QuickAddTagActions } from './QuickAddRows';

interface MultiSelectBodyProps {
  entries: DirEntry[];
  /** Tags that every selected entry carries — the bulk-edit surface. */
  commonTags: string[];
  tagColors: Record<string, string>;
  tagGroups: TagGroup[];
  t: TFunction;
  readOnly: boolean;
  stages: WorkflowStage[];
  stageValues: string[];
  tagActions: QuickAddTagActions;
  openPeriodDialog: ReturnType<typeof usePeriodTagDialog>['openDialog'];
  handleAddTag: (tag: string) => void;
  handleRemoveTag: (tag: string) => void;
}

/** What the tray shows for several selected entries. */
export function MultiSelectBody({
  entries,
  commonTags,
  tagColors,
  tagGroups,
  t,
  readOnly,
  stages,
  stageValues,
  tagActions,
  openPeriodDialog,
  handleAddTag,
  handleRemoveTag,
}: MultiSelectBodyProps) {
  return (
    <Stack spacing={2}>
      <Typography variant="subtitle2">
        {t('nSelected', { count: entries.length })}
      </Typography>

      <Box>
        <Typography variant="caption" color="text.secondary">
          {t('tags')}
        </Typography>
        <Box sx={{ mt: 0.5 }}>
          <InlineTagInput
            tags={commonTags}
            tagColors={tagColors}
            groups={tagGroups}
            t={t}
            onAdd={handleAddTag}
            onRemove={handleRemoveTag}
            readOnly={readOnly}
          />
        </Box>
      </Box>

      <QuickAddRows
        readOnly={readOnly}
        stages={stages}
        stageValues={stageValues}
        tagColors={tagColors}
        tagActions={tagActions}
        openPeriodDialog={openPeriodDialog}
      />

      <Typography variant="caption" color="text.secondary">
        {t('selectedSummary', {
          folders: entries.filter((e) => e.isDirectory).length,
          files: entries.filter((e) => e.isFile).length,
        })}
      </Typography>
    </Stack>
  );
}
