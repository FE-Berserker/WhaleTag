import { useTranslation } from 'react-i18next';
import {
  Button,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';

import { SettingsGroup, SettingsRow } from '../settings/primitives';
import type { DraftShare, ShareProblem } from './draft';
import { shareProblemText } from './text';

export interface ShareFoldersGroupProps {
  /** False until the snapshot arrived; the empty note is drawn only then. */
  loaded: boolean;
  shares: DraftShare[];
  /** What is wrong with each row, in its order; null where the row is sound. */
  problems: (ShareProblem | null)[];
  /** A folder just chosen for the list that is already on it. */
  folderTwice: boolean;
  canEdit: boolean;
  /** A shared folder by name for the list ("Home › Photos"); a path outside every location as is. */
  labelOf: (folderPath: string) => string;
  /** `\\COMPUTER\name` for a share name Windows would take; null otherwise. */
  addressOf: (shareName: string) => string | null;
  /** What was copied last (`address:<key>`), for the tooltip feedback. */
  copied: string | null;
  /** Opens the folder picker. */
  onAdd: () => void;
  onPatch: (key: number, patch: Partial<DraftShare>) => void;
  onRemove: (key: number) => void;
  /** Copies `text` and marks `key` as copied. */
  onCopy: (key: string, text: string) => void;
}

/** The shared folders as rows: the folder by name, an editable share name, the address to hand out, and a remove button. */
export default function ShareFoldersGroup({
  loaded,
  shares,
  problems,
  folderTwice,
  canEdit,
  labelOf,
  addressOf,
  copied,
  onAdd,
  onPatch,
  onRemove,
  onCopy,
}: ShareFoldersGroupProps) {
  const { t } = useTranslation();
  return (
    <SettingsGroup
      title={t('shareFolders')}
      description={t('shareFoldersHint')}
      action={
        <Button size="small" startIcon={<AddIcon />} disabled={!canEdit} onClick={onAdd}>
          {t('shareAddFolder')}
        </Button>
      }
    >
      {loaded && shares.length === 0 && !folderTwice ? (
        <SettingsRow
          label={
            <Typography variant="caption" color="text.secondary">
              {t('shareNoShares')}
            </Typography>
          }
        />
      ) : null}
      {folderTwice ? (
        <SettingsRow
          label={
            <Typography variant="caption" color="error">
              {t('shareFolderTwice')}
            </Typography>
          }
        />
      ) : null}
      {shares.map((s, index) => {
        const problem = problems[index];
        const label = labelOf(s.folderPath);
        const address = addressOf(s.shareName);
        const copyKey = `address:${s.key}`;
        const copyLabel = t('shareCopyAddress');
        return (
          <SettingsRow
            key={s.key}
            label={label}
            hint={
              problem ? (
                <Typography variant="caption" color="error">
                  {shareProblemText(t, problem)}
                </Typography>
              ) : undefined
            }
            fullWidth
          >
            <Stack
              direction="row"
              spacing={1}
              sx={{ alignItems: 'flex-start', flexWrap: 'wrap' }}
            >
              <TextField
                label={t('shareName')}
                value={s.shareName}
                error={problem === 'NameInvalid' || problem === 'NameTwice'}
                disabled={!canEdit}
                onChange={(e) => onPatch(s.key, { shareName: e.target.value })}
                slotProps={{ input: { 'aria-label': `${t('shareName')} ${label}` } }}
                size="small"
                margin="none"
                sx={{ minWidth: 180 }}
              />
              <TextField
                value={address ?? ''}
                placeholder={t('sharePath')}
                disabled={!canEdit || address === null}
                slotProps={{
                  input: {
                    readOnly: true,
                    'aria-label': `${t('sharePath')} ${label}`,
                    sx: { fontFamily: 'monospace', fontSize: 13 },
                    endAdornment: (
                      <InputAdornment position="end">
                        <Tooltip
                          title={copied === copyKey ? t('shareAddressCopied') : copyLabel}
                        >
                          <IconButton
                            size="small"
                            aria-label={copyLabel}
                            disabled={!canEdit || address === null}
                            onClick={() => onCopy(copyKey, address ?? '')}
                          >
                            <ContentCopyIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </InputAdornment>
                    ),
                  },
                }}
                size="small"
                margin="none"
                sx={{ flex: '1 1 220px' }}
              />
              <IconButton
                size="small"
                aria-label={`${t('remove')} ${label}`}
                disabled={!canEdit}
                onClick={() => onRemove(s.key)}
                sx={{ mt: 1 }}
              >
                <DeleteOutlinedIcon fontSize="small" />
              </IconButton>
            </Stack>
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}
