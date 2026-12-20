import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CasinoIcon from '@mui/icons-material/Casino';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';

import type { WinShareStatus } from '../../../shared/win-share-types';
import { knownSharePassword } from '../../domain/share-credentials';
import { SettingsGroup, SettingsRow } from '../settings/primitives';
import type { AddingUser, DraftUser, NameProblem } from './draft';
import { nameProblemText } from './text';

export interface ShareUsersGroupProps {
  /** False until the snapshot arrived; the empty note is drawn only then. */
  loaded: boolean;
  users: DraftUser[];
  /** The accounts as Windows has them, for the hint under a row. */
  status: WinShareStatus | null;
  /** The "add user" form, while it is open. */
  adding: AddingUser | null;
  /** What is wrong with the name in that form; null while it is sound or empty. */
  addingError: NameProblem | null;
  /** Whether the form's "Add" may be pressed. */
  canAdd: boolean;
  /** An apply is on its way: generating a name is off meanwhile. */
  busy: boolean;
  canEdit: boolean;
  /** The user whose password row is open, and what was typed there. */
  editing: { key: number; password: string } | null;
  /** What was copied last (`user:<key>`), for the tooltip feedback. */
  copied: string | null;
  onBeginAdd: () => void;
  onAddingChange: (next: AddingUser) => void;
  onCancelAdd: () => void;
  onConfirmAdd: () => void;
  /** Fills the form with a user name and a password. */
  onGenerate: () => void;
  /** Opens the password row of a user. */
  onBeginEdit: (key: number) => void;
  onEditingChange: (next: { key: number; password: string }) => void;
  onCancelEdit: () => void;
  onConfirmPassword: () => void;
  onCopyUser: (user: DraftUser) => void;
  /** Asks first when the user can open a shared folder today. */
  onRemoveUser: (user: DraftUser) => void;
}

/** The share users as rows — change the password, copy the sign-in, remove — and the form that adds one. */
export default function ShareUsersGroup({
  loaded,
  users,
  status,
  adding,
  addingError,
  canAdd,
  busy,
  canEdit,
  editing,
  copied,
  onBeginAdd,
  onAddingChange,
  onCancelAdd,
  onConfirmAdd,
  onGenerate,
  onBeginEdit,
  onEditingChange,
  onCancelEdit,
  onConfirmPassword,
  onCopyUser,
  onRemoveUser,
}: ShareUsersGroupProps) {
  const { t } = useTranslation();
  return (
    <SettingsGroup
      title={t('shareUsers')}
      description={t('shareUsersHint')}
      action={
        adding ? null : (
          <Button size="small" startIcon={<AddIcon />} disabled={!canEdit} onClick={onBeginAdd}>
            {t('shareAddUser')}
          </Button>
        )
      }
    >
      {adding ? (
        <SettingsRow label={t('shareAddUser')} fullWidth>
          <Stack
            spacing={1}
            onKeyDown={(e) => {
              // Enter inside a field confirms; on a button it presses that button.
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT')
                onConfirmAdd();
            }}
          >
            <Box>
              <Button size="small" startIcon={<CasinoIcon />} onClick={onGenerate} disabled={busy}>
                {t('shareGenerate')}
              </Button>
            </Box>
            <Stack
              direction="row"
              spacing={1}
              sx={{ flexWrap: 'wrap', alignItems: 'flex-start' }}
            >
              <TextField
                label={t('shareUsername')}
                value={adding.name}
                error={addingError !== null}
                helperText={addingError ? nameProblemText(t, addingError) : undefined}
                onChange={(e) => onAddingChange({ ...adding, name: e.target.value })}
                size="small"
                margin="none"
                sx={{ minWidth: 160 }}
              />
              <TextField
                label={t('sharePassword')}
                type="password"
                value={adding.password}
                onChange={(e) => onAddingChange({ ...adding, password: e.target.value })}
                size="small"
                margin="none"
                sx={{ minWidth: 160 }}
                autoComplete="new-password"
              />
              <Button size="small" onClick={onConfirmAdd} disabled={!canAdd} sx={{ mt: 1 }}>
                {t('add')}
              </Button>
              <Button size="small" onClick={onCancelAdd} sx={{ mt: 1 }}>
                {t('cancel')}
              </Button>
            </Stack>
          </Stack>
        </SettingsRow>
      ) : null}
      {loaded && users.length === 0 ? (
        <SettingsRow
          label={
            <Typography variant="caption" color="text.secondary">
              {t('shareNoUsers')}
            </Typography>
          }
        />
      ) : null}
      {users.map((u) => {
        const account =
          u.persisted && status
            ? status.accounts.find((a) => a.name.toLowerCase() === u.name.toLowerCase())
            : undefined;
        const knownPassword = u.password ?? knownSharePassword(u.name);
        const copyLabel = knownPassword !== null ? t('shareCopyUser') : t('shareCopyUserName');
        return (
          <Fragment key={u.key}>
            <SettingsRow
              label={u.name}
              hint={
                account && !account.exists
                  ? t('shareAccountMissing')
                  : account && !account.enabled
                    ? t('shareBoardAccountDisabled')
                    : u.persisted
                      ? undefined
                      : t('sharePasswordPending')
              }
              align="start"
            >
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                {u.persisted ? (
                  <Button size="small" disabled={!canEdit} onClick={() => onBeginEdit(u.key)}>
                    {t('shareChangePassword')}
                  </Button>
                ) : null}
                <Tooltip title={copied === `user:${u.key}` ? t('shareUserCopied') : copyLabel}>
                  <IconButton
                    size="small"
                    aria-label={`${copyLabel} ${u.name}`}
                    disabled={!canEdit}
                    onClick={() => onCopyUser(u)}
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <IconButton
                  size="small"
                  aria-label={`${t('remove')} ${u.name}`}
                  disabled={!canEdit}
                  onClick={() => onRemoveUser(u)}
                >
                  <DeleteOutlinedIcon fontSize="small" />
                </IconButton>
              </Stack>
            </SettingsRow>
            {editing !== null && editing.key === u.key ? (
              <SettingsRow label={`${t('sharePassword')}: ${u.name}`} fullWidth>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                  <TextField
                    type="password"
                    value={editing.password}
                    onChange={(e) => onEditingChange({ key: u.key, password: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onConfirmPassword();
                    }}
                    slotProps={{
                      input: { 'aria-label': `${t('sharePassword')} ${u.name}` },
                    }}
                    size="small"
                    margin="none"
                    autoComplete="new-password"
                    sx={{ minWidth: 200 }}
                  />
                  <Button
                    size="small"
                    onClick={onConfirmPassword}
                    disabled={editing.password === ''}
                  >
                    {t('save')}
                  </Button>
                  <Button size="small" onClick={onCancelEdit}>
                    {t('cancel')}
                  </Button>
                </Stack>
              </SettingsRow>
            ) : null}
          </Fragment>
        );
      })}
    </SettingsGroup>
  );
}
