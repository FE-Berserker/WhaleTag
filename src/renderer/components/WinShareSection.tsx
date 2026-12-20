import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { Alert, Box, Button, Stack, Switch, Typography } from '@mui/material';

import type { RootState } from '-/reducers';
import { errorMessage } from '-/services/errors';
import {
  formatShareCredentials,
  generateSharePassword,
  generateShareUserName,
  knownSharePassword,
} from '../domain/share-credentials';
import WinShareFolderPicker from './WinShareFolderPicker';
import {
  addingProblem,
  sharesOfUser,
  type AddingUser,
  type DraftUser,
  type RemovingUser,
} from './win-share-settings/draft';
import { folderLabelText, shareAddressFor, statusLineText } from './win-share-settings/text';
import {
  _setCopyFeedbackMsForTest,
  useCopyFeedback,
} from './win-share-settings/useCopyFeedback';
import { useWinShareDraft } from './win-share-settings/useWinShareDraft';
import RemoveUserDialog from './win-share-settings/RemoveUserDialog';
import ShareFoldersGroup from './win-share-settings/ShareFoldersGroup';
import ShareUsersGroup from './win-share-settings/ShareUsersGroup';
import { SettingsGroup, SettingsRow } from './settings/primitives';

/**
 * Settings › Folder sharing (docs/22): the shared folders, as many as the
 * user likes, and the computer's share users — the local Windows accounts
 * WhaleTag creates and manages, one list for every share. Who may open which
 * folder is decided in that folder's workbench, not here. This pane edits a
 * draft; "Apply" sends it in one `share:apply`, which raises a single UAC
 * prompt and makes Windows match it. Passwords are never persisted: they
 * live in the draft until that apply and, for the rest of this app run, in
 * memory (`domain/share-credentials`) so they can be copied and handed out.
 *
 * The draft, its rules and the two lists are in
 * [win-share-settings/](./win-share-settings/): `useWinShareDraft` reads
 * and applies, the rule functions in `draft.ts` and `text.ts` say what is
 * wrong with a row and how it is worded, and the two groups draw the rows.
 * This file holds the pane together: the forms beside the rows (a user
 * being added, a password being changed, a removal being asked about, the
 * folder picker), the copy buttons, and the apply bar.
 */

/** Test-only: shortens the copy feedback timer. */
export { _setCopyFeedbackMsForTest };

export default function WinShareSection(): JSX.Element {
  const { t } = useTranslation();
  const locations = useSelector((s: RootState) => s.locations.items);
  // The forms beside the rows; nothing is applied while one of them is open.
  const [adding, setAdding] = useState<AddingUser | null>(null);
  const [editing, setEditing] = useState<{ key: number; password: string } | null>(null);
  const [removing, setRemoving] = useState<RemovingUser | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The apply that a "folder already on the list" note belongs to: the note goes with the next one.
  const [folderTwiceAt, setFolderTwiceAt] = useState<number | null>(null);
  const { copied, flashCopied } = useCopyFeedback();
  const share = useWinShareDraft(adding === null && editing === null && removing === null);
  const { status, draft, config, shares, users, canEdit, problems, canApply, busy } = share;
  const folderTwice = folderTwiceAt === share.applied;

  // Inside a location the folder is shown by name ("Home › Photos"); a path
  // outside every location is shown as is.
  const folderLabel = (folderPath: string): string => folderLabelText(locations, folderPath);
  const addressOf = (shareName: string): string | null =>
    shareAddressFor(status?.computerName, shareName);
  const addingName = adding?.name.trim() ?? '';
  const addingError = addingProblem(users, addingName);
  const canAdd =
    adding !== null && addingName !== '' && addingError === null && adding.password !== '';
  const editingUser = users.find((u) => u.key === editing?.key) ?? null;
  const statusLine = statusLineText(t, share.notice, share.shareMissing);

  /** The password row is drawn inside the user's row: it goes with the user. */
  const removeUser = (key: number): void => {
    share.removeUser(key);
    setEditing((e) => (e !== null && e.key === key ? null : e));
  };

  /** Called by the in-app picker with a folder chosen from one of the locations. */
  const chooseFolder = (dir: string): void => {
    setPickerOpen(false);
    if (!draft) return;
    const added = share.addFolder(dir);
    setFolderTwiceAt(added ? null : share.applied);
  };

  /** Removing a share user deletes their Windows account, so it is confirmed when they can open something today. */
  const askRemoveUser = (user: DraftUser): void => {
    const open = config ? sharesOfUser(config, user.name) : [];
    if (user.persisted && open.length > 0) {
      setRemoving({
        key: user.key,
        name: user.name,
        shares: open.map((s) => folderLabel(s.folderPath)),
      });
      return;
    }
    removeUser(user.key);
  };

  const confirmRemove = (): void => {
    if (removing) removeUser(removing.key);
    setRemoving(null);
  };

  const confirmAdd = (): void => {
    if (!adding || !canAdd) return;
    share.addUser({ name: addingName, persisted: false, password: adding.password });
    setAdding(null);
  };

  const confirmPassword = (): void => {
    if (!editing || editing.password === '' || !editingUser) return;
    share.patchUser(editing.key, { password: editing.password });
    setEditing(null);
  };

  /** Fills the form with a user name and a password; clicking again draws a new pair. */
  const generateCredentials = (): void => {
    if (!adding) return;
    setAdding({
      ...adding,
      name: generateShareUserName(users.map((u) => u.name)),
      password: generateSharePassword(),
    });
  };

  const copyText = (key: string, text: string): void => {
    if (!navigator.clipboard) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => flashCopied(key))
      .catch((e) => share.reportError(errorMessage(e)));
  };

  /**
   * Copies one user's sign-in. The address names the one folder they may
   * open, when it is exactly one; a password is included while one is known.
   */
  const copyUser = (user: DraftUser): void => {
    const open = config ? sharesOfUser(config, user.name) : [];
    copyText(
      `user:${user.key}`,
      formatShareCredentials({
        heading: t('shareCopyHeading'),
        addressLabel: t('sharePath'),
        userLabel: t('shareUsername'),
        passwordLabel: t('sharePassword'),
        address: open.length === 1 ? addressOf(open[0].shareName) : null,
        name: user.name,
        password: user.password ?? knownSharePassword(user.name),
      })
    );
  };

  return (
    <Stack sx={{ gap: 2 }}>
      {share.error ? (
        <Alert severity="error" onClose={share.dismissError}>
          {t('shareError', { message: share.error })}
        </Alert>
      ) : null}
      {share.keepAwakeError ? (
        <Alert severity="error" onClose={share.dismissKeepAwakeError}>
          {t('shareKeepAwakeError', { message: share.keepAwakeError })}
        </Alert>
      ) : null}
      {status?.error ? (
        <Alert severity="warning">{t('shareStatusError', { message: status.error })}</Alert>
      ) : null}
      {share.warning ? <Alert severity="warning">{share.warning}</Alert> : null}
      {status && !status.supported ? <Alert severity="info">{t('shareWindowsOnly')}</Alert> : null}

      <ShareFoldersGroup
        loaded={draft !== null}
        shares={shares}
        problems={problems}
        folderTwice={folderTwice}
        canEdit={canEdit}
        labelOf={folderLabel}
        addressOf={addressOf}
        copied={copied}
        onAdd={() => setPickerOpen(true)}
        onPatch={share.patchShare}
        onRemove={share.removeShare}
        onCopy={copyText}
      />

      <ShareUsersGroup
        loaded={draft !== null}
        users={users}
        status={status}
        adding={adding}
        addingError={addingError}
        canAdd={canAdd}
        busy={busy}
        canEdit={canEdit}
        editing={editing}
        copied={copied}
        onBeginAdd={() => setAdding({ name: '', password: '' })}
        onAddingChange={setAdding}
        onCancelAdd={() => setAdding(null)}
        onConfirmAdd={confirmAdd}
        onGenerate={generateCredentials}
        onBeginEdit={(key) => setEditing({ key, password: '' })}
        onEditingChange={setEditing}
        onCancelEdit={() => setEditing(null)}
        onConfirmPassword={confirmPassword}
        onCopyUser={copyUser}
        onRemoveUser={askRemoveUser}
      />

      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', px: 2, py: 1.5 }}>
        <Button variant="contained" size="small" onClick={share.submit} disabled={!canApply}>
          {busy ? t('shareApplying') : t('shareApply')}
        </Button>
        <Typography variant="caption" color="text.secondary">
          {statusLine ?? t('shareUacHint')}
        </Typography>
      </Box>

      <SettingsGroup>
        <SettingsRow
          id="settings-anchor-share-keep-awake"
          label={t('shareKeepAwake')}
          hint={t('shareKeepAwakeHint')}
        >
          <Switch
            checked={share.keepAwake}
            onChange={(e) => share.toggleKeepAwake(e.target.checked)}
            disabled={!share.canToggleKeepAwake}
            slotProps={{ input: { 'aria-label': t('shareKeepAwake') } }}
          />
        </SettingsRow>
      </SettingsGroup>

      <RemoveUserDialog
        removing={removing}
        onClose={() => setRemoving(null)}
        onConfirm={confirmRemove}
      />

      <WinShareFolderPicker
        open={pickerOpen}
        initialPath={null}
        onCancel={() => setPickerOpen(false)}
        onSelect={chooseFolder}
      />
    </Stack>
  );
}
