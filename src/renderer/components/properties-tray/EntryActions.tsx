import { IconButton, Stack, Tooltip } from '@mui/material';
import LaunchIcon from '@mui/icons-material/Launch';
import DeleteIcon from '@mui/icons-material/Delete';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';

/** The Open and Delete buttons under the single-selection panel. */
export function EntryActions({
  single,
  readOnly,
  onOpen,
  onDelete,
  t,
}: {
  single: DirEntry;
  readOnly: boolean;
  onOpen: (entry: DirEntry) => void;
  onDelete: (entry: DirEntry) => void;
  t: TFunction;
}) {
  return (
    <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
      <Tooltip title={t('open')}>
        <IconButton size="small" aria-label={t('open')} onClick={() => onOpen(single)}>
          <LaunchIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title={t('delete')}>
        <span>
          <IconButton
            size="small"
            onClick={() => onDelete(single)}
            disabled={readOnly}
            aria-label={t('delete')}
          >
            <DeleteIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Stack>
  );
}
