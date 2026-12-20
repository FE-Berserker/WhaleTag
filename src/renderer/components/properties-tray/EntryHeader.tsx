import type { Dispatch, SetStateAction } from 'react';
import { Box, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material';
import EditIcon from '@mui/icons-material/Edit';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import ThumbIcon from '-/components/ThumbIcon';
import { stripTagsFromName } from '-/services/tags';
import { isImeComposing } from '../ime-guard';

/** Thumbnail, name (inline rename while `renaming`) and kind of the selected entry. */
export function EntryHeader({
  single,
  thumbCache,
  renaming,
  newName,
  readOnly,
  t,
  setRenaming,
  setNewName,
  handleRenameStart,
  handleRenameCommit,
}: {
  single: DirEntry;
  thumbCache: Map<string, string>;
  renaming: boolean;
  newName: string;
  readOnly: boolean;
  t: TFunction;
  setRenaming: Dispatch<SetStateAction<boolean>>;
  setNewName: Dispatch<SetStateAction<string>>;
  handleRenameStart: () => void;
  handleRenameCommit: () => Promise<void>;
}) {
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
      <Box sx={{ flexShrink: 0, lineHeight: 0 }}>
        <ThumbIcon entry={single} thumbCache={thumbCache} size={48} />
      </Box>
      <Box sx={{ minWidth: 0, flex: 1, overflow: 'hidden' }}>
        {renaming ? (
          <TextField
            size="small"
            fullWidth
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') void handleRenameCommit();
              if (e.key === 'Escape') {
                setRenaming(false);
                setNewName(stripTagsFromName(single.name));
              }
            }}
            onBlur={handleRenameCommit}
            disabled={readOnly}
          />
        ) : (
          <Typography variant="subtitle2" noWrap>
            {stripTagsFromName(single.name)}
          </Typography>
        )}
        <Typography variant="caption" color="text.secondary" noWrap>
          {single.isDirectory ? t('folder') : t('file')}
        </Typography>
      </Box>
      {!renaming && (
        <Tooltip title={t('rename')}>
          <span>
            <IconButton
              size="small"
              onClick={handleRenameStart}
              disabled={readOnly}
              aria-label={t('rename')}
            >
              <EditIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      )}
    </Stack>
  );
}
