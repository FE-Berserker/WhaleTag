import { Fragment, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import type { TFunction } from 'i18next';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  InputAdornment,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CasinoIcon from '@mui/icons-material/Casino';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';

import type { RootState } from '-/reducers';
import { ipcApi } from '-/services/ipc-api';
import { errorMessage } from '-/services/errors';
import {
  forgetSharePassword,
  formatShareCredentials,
  generateSharePassword,
  generateShareUserName,
  knownSharePassword,
  rememberSharePassword,
} from '../domain/share-credentials';
import { locationContaining, sharedFolderSegments } from '../domain/shared-folder';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';
import WinShareFolderPicker from './WinShareFolderPicker';
import { SettingsGroup, SettingsRow } from './settings/primitives';
import {
  isValidAccountName,
  isValidShareName,
  suggestShareName,
} from '../../shared/win-share-rules';
import type {
  WinShareApplyRequest,
  WinShareConfig,
  WinShareFolder,
  WinSharePoolUser,
  WinShareStatus,
} from '../../shared/win-share-types';

/**
 * Settings › Folder sharing (docs/22): the shared folders, as many as the
 * user likes, and the computer's share users — the local Windows accounts
 * WhaleTag creates and manages, one list for every share. Who may open which
 * folder is decided in that folder's workbench, not here. This pane edits a
 * draft; "Apply" sends it in one `share:apply`, which raises a single UAC
 * prompt and makes Windows match it. Passwords are never persisted: they
 * live in the draft until that apply and, for the rest of this app run, in
 * memory (`domain/share-credentials`) so they can be copied and handed out.
 */

/** One row of the shared-folder list. */
interface DraftShare {
  /** Stable row identity, so a row keeps its fields while the list changes. */
  key: number;
  folderPath: string;
  shareName: string;
}

/** One row of the share-user list. `password` is kept only until the next apply. */
interface DraftUser {
  key: number;
  name: string;
  /** Part of the persisted config, so its password can be changed. */
  persisted: boolean;
  password?: string;
}

interface Draft {
  shares: DraftShare[];
  users: DraftUser[];
}

interface AddingUser {
  name: string;
  password: string;
}

/** A share user whose removal waits to be confirmed. */
interface RemovingUser {
  key: number;
  name: string;
  /** The shared folders they may open now, by name. */
  shares: string[];
}

let nextKey = 1;

function draftFromConfig(config: WinShareConfig): Draft {
  return {
    shares: config.shares.map((s) => ({
      key: nextKey++,
      folderPath: s.folderPath,
      shareName: s.shareName,
    })),
    users: config.users.map((u) => ({ key: nextKey++, name: u.name, persisted: true })),
  };
}

/** Folders are compared as Windows compares them: case and slash do not matter, a trailing separator neither. */
function folderKey(folderPath: string): string {
  return folderPath.trim().replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
}

function sameShares(draft: DraftShare[], applied: WinShareFolder[]): boolean {
  return (
    draft.length === applied.length &&
    draft.every(
      (s, i) => s.folderPath.trim() === applied[i].folderPath && s.shareName.trim() === applied[i].shareName
    )
  );
}

function sameUsers(draft: DraftUser[], applied: WinSharePoolUser[]): boolean {
  return draft.length === applied.length && draft.every((u, i) => u.name === applied[i].name);
}

type ShareProblem = 'FolderRequired' | 'NameInvalid' | 'FolderTwice' | 'NameTwice';
type NameProblem = 'Invalid' | 'Duplicate';

/** What is wrong with each shared-folder row, in its order; null when the row is sound. */
function shareProblems(shares: DraftShare[]): (ShareProblem | null)[] {
  const folders = new Set<string>();
  const names = new Set<string>();
  return shares.map((s) => {
    const folderPath = s.folderPath.trim();
    const shareName = s.shareName.trim();
    if (folderPath === '') return 'FolderRequired';
    if (shareName === '' || !isValidShareName(shareName)) return 'NameInvalid';
    if (folders.has(folderKey(folderPath))) return 'FolderTwice';
    if (names.has(shareName.toLowerCase())) return 'NameTwice';
    folders.add(folderKey(folderPath));
    names.add(shareName.toLowerCase());
    return null;
  });
}

/** What is wrong with each share-user row, in its order; null when the row is sound. */
function userProblems(users: DraftUser[]): (NameProblem | null)[] {
  const seen = new Set<string>();
  return users.map((u) => {
    const name = u.name.trim();
    if (!isValidAccountName(name)) return 'Invalid';
    if (seen.has(name.toLowerCase())) return 'Duplicate';
    seen.add(name.toLowerCase());
    return null;
  });
}

/**
 * The messages for the problems above are spelled out one key at a time
 * instead of built as `` t(`share${problem}`) `` so the locale guard can see
 * every reference.
 */
function shareProblemText(t: TFunction, problem: ShareProblem): string {
  switch (problem) {
    case 'FolderRequired':
      return t('shareFolderRequired');
    case 'NameInvalid':
      return t('shareNameInvalid');
    case 'FolderTwice':
      return t('shareFolderTwice');
    case 'NameTwice':
      return t('shareNameTwice');
  }
}

function nameProblemText(t: TFunction, problem: NameProblem): string {
  return problem === 'Invalid' ? t('shareUserInvalid') : t('shareUserDuplicate');
}

/** How long a copied value stays marked as copied. */
const COPY_FEEDBACK_MS = 1500;
/** Test-only override of the copy feedback timer; callers own restoring it. */
let copyFeedbackMs = COPY_FEEDBACK_MS;

/** Test hook: shorten the copy feedback timer. */
export function _setCopyFeedbackMsForTest(ms: number): void {
  copyFeedbackMs = ms;
}

export default function WinShareSection(): JSX.Element {
  const { t } = useTranslation();
  const locations = useSelector((s: RootState) => s.locations.items);
  const [status, setStatus] = useState<WinShareStatus | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [adding, setAdding] = useState<AddingUser | null>(null);
  const [editing, setEditing] = useState<{ key: number; password: string } | null>(
    null
  );
  const [removing, setRemoving] = useState<RemovingUser | null>(null);
  const [busy, setBusy] = useState(false);
  /** The keep-awake switch is being turned; it is the only control that waits. */
  const [keepAwakeBusy, setKeepAwakeBusy] = useState(false);
  /** The keep-awake switch failed to turn; its own wording, as nothing was "applied". */
  const [keepAwakeError, setKeepAwakeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<'applied' | 'cancelled' | null>(null);
  /** Set when Windows took the changes but something around them did not work. */
  const [warning, setWarning] = useState<string | null>(null);
  /** A folder just chosen for the list that is already on it. */
  const [folderTwice, setFolderTwice] = useState(false);
  /** What was copied last (`address:<key>` or `user:<key>`), for the tooltip feedback. */
  const [copied, setCopied] = useState<string | null>(null);
  /** One timer per copied thing, so ending one feedback does not end another's. */
  const copyTimers = useRef(new Map<string, number>());
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void ipcApi
      .getWinShareStatus()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        setDraft(draftFromConfig(s.config));
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timers = copyTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const patchShare = (key: number, p: Partial<DraftShare>): void =>
    setDraft((d) =>
      d ? { ...d, shares: d.shares.map((s) => (s.key === key ? { ...s, ...p } : s)) } : d
    );
  const patchUser = (key: number, p: Partial<DraftUser>): void =>
    setDraft((d) =>
      d ? { ...d, users: d.users.map((u) => (u.key === key ? { ...u, ...p } : u)) } : d
    );
  const removeShare = (key: number): void =>
    setDraft((d) => (d ? { ...d, shares: d.shares.filter((s) => s.key !== key) } : d));
  /** The password row is drawn inside the user's row: it goes with the user. */
  const removeUser = (key: number): void => {
    setDraft((d) => (d ? { ...d, users: d.users.filter((u) => u.key !== key) } : d));
    setEditing((e) => (e !== null && e.key === key ? null : e));
  };

  // Inside a location the folder is shown by name ("Home › Photos"); a path
  // outside every location is shown as is.
  const folderLabel = (folderPath: string): string => {
    const location = folderPath ? locationContaining(locations, folderPath) : null;
    const segments = location ? sharedFolderSegments(location, folderPath) : null;
    return segments ? segments.join(' › ') : folderPath;
  };

  /** `\\COMPUTER\name` for a share name that Windows would take; null otherwise. */
  const addressOf = (shareName: string): string | null => {
    const name = shareName.trim();
    if (!status?.computerName || !name || !isValidShareName(name)) return null;
    return `\\\\${status.computerName}\\${name}`;
  };

  const config = status?.config ?? null;
  const shares = draft?.shares ?? [];
  const users = draft?.users ?? [];
  const canEdit = draft !== null && !busy && status?.supported === true;
  const problems = shareProblems(shares);
  const userIssues = userProblems(users);
  const addingName = adding?.name.trim() ?? '';
  const addingTaken =
    addingName !== '' && users.some((u) => u.name.toLowerCase() === addingName.toLowerCase());
  const addingError =
    adding && addingName !== ''
      ? !isValidAccountName(addingName)
        ? 'Invalid'
        : addingTaken
          ? 'Duplicate'
          : null
      : null;
  const canAdd =
    adding !== null && addingName !== '' && addingError === null && adding.password !== '';
  const editingUser = users.find((u) => u.key === editing?.key) ?? null;
  /** A share Windows no longer has comes back by applying the list as it stands. */
  const shareMissing = status !== null && status.actual.some((a) => a === null);
  /** The list of share users travels along only when it changed: who may open a folder is not decided here. */
  const poolChanged =
    draft !== null &&
    config !== null &&
    (!sameUsers(draft.users, config.users) ||
      draft.users.some((u) => u.password !== undefined));
  const dirty =
    draft !== null &&
    config !== null &&
    (!sameShares(draft.shares, config.shares) || poolChanged || shareMissing);
  const canApply =
    canEdit &&
    dirty &&
    problems.every((p) => p === null) &&
    userIssues.every((p) => p === null) &&
    adding === null &&
    editing === null &&
    removing === null;
  /** The keep-awake switch (docs/22 §3.7): on in the saved settings, and not while an apply or its own change is in flight. */
  const keepAwake = config?.keepAwake === true;
  const canToggleKeepAwake = status?.supported === true && !busy && !keepAwakeBusy;

  /** Called by the in-app picker with a folder chosen from one of the locations. */
  const chooseFolder = (dir: string): void => {
    setPickerOpen(false);
    if (!draft) return;
    if (shares.some((s) => folderKey(s.folderPath) === folderKey(dir))) {
      setFolderTwice(true);
      return;
    }
    setFolderTwice(false);
    setDraft({
      ...draft,
      shares: [
        ...draft.shares,
        { key: nextKey++, folderPath: dir, shareName: suggestShareName(dir) },
      ],
    });
  };

  /** Removing a share user deletes their Windows account, so it is confirmed when they can open something today. */
  const askRemoveUser = (user: DraftUser): void => {
    const open = (config?.shares ?? [])
      .filter((s) => s.users.some((u) => u.name.toLowerCase() === user.name.toLowerCase()))
      .map((s) => folderLabel(s.folderPath));
    if (user.persisted && open.length > 0) {
      setRemoving({ key: user.key, name: user.name, shares: open });
      return;
    }
    removeUser(user.key);
  };

  const confirmRemove = (): void => {
    if (removing) removeUser(removing.key);
    setRemoving(null);
  };

  const confirmAdd = (): void => {
    if (!adding || !canAdd || !draft) return;
    setDraft({
      ...draft,
      users: [
        ...draft.users,
        { key: nextKey++, name: addingName, persisted: false, password: adding.password },
      ],
    });
    setAdding(null);
  };

  const confirmPassword = (): void => {
    if (!editing || editing.password === '' || !editingUser) return;
    patchUser(editing.key, { password: editing.password });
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

  const submit = (): void => {
    if (!draft || !config || !canApply) return;
    const req: WinShareApplyRequest = {
      kind: 'shares',
      shares: draft.shares.map(({ folderPath, shareName }) => ({
        folderPath: folderPath.trim(),
        shareName: shareName.trim(),
      })),
      ...(poolChanged
        ? {
            users: draft.users.map(({ name, password }) => ({
              name,
              ...(password ? { password } : {}),
            })),
          }
        : {}),
    };
    // A user dropped from the list loses their account, and with it access to every share.
    const kept = new Set(draft.users.map((u) => u.name.toLowerCase()));
    const removeUsers = config.users.filter((u) => !kept.has(u.name.toLowerCase())).map((u) => u.name);
    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    void ipcApi
      .applyWinShare(req)
      .then((r) => {
        // A declined prompt leaves everything as it was: the draft stays, so
        // "Apply" can simply be pressed again.
        if (r.cancelled) {
          setNotice('cancelled');
          return;
        }
        // The sidebar and the workbenches re-read which locations share or are shared.
        window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
        setWarning(r.warning);
        // Passwords set by this apply stay in memory for the rest of the app
        // run so they can still be copied; a deleted account is forgotten.
        for (const name of removeUsers) forgetSharePassword(name);
        for (const u of draft.users) {
          if (u.password) rememberSharePassword(u.name, u.password);
        }
        setStatus(r.status);
        setDraft(draftFromConfig(r.status.config));
        setFolderTwice(false);
        setNotice('applied');
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };

  /** Shows "copied" for a moment; a feedback of another key keeps its own timer. */
  const flashCopied = (key: string): void => {
    setCopied(key);
    const timers = copyTimers.current;
    window.clearTimeout(timers.get(key));
    timers.set(
      key,
      window.setTimeout(() => {
        timers.delete(key);
        setCopied((current) => (current === key ? null : current));
      }, copyFeedbackMs)
    );
  };

  /**
   * Turns the keep-awake switch (docs/22 §3.7). It takes effect at once — no
   * UAC prompt, nothing to apply — and the answered snapshot replaces the
   * status. The draft is left alone: the switch touches neither the folders
   * nor the users, so unsaved edits stay in place.
   */
  const toggleKeepAwake = (enabled: boolean): void => {
    setKeepAwakeBusy(true);
    setKeepAwakeError(null);
    void ipcApi
      .setShareKeepAwake(enabled)
      .then((s) => setStatus(s))
      .catch((e) => setKeepAwakeError(errorMessage(e)))
      .finally(() => setKeepAwakeBusy(false));
  };

  const copyText = (key: string, text: string): void => {
    if (!navigator.clipboard) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => flashCopied(key))
      .catch((e) => setError(errorMessage(e)));
  };

  /**
   * Copies one user's sign-in. The address names the one folder they may
   * open, when it is exactly one; a password is included while one is known.
   */
  const copyUser = (user: DraftUser): void => {
    const open = (config?.shares ?? []).filter((s) =>
      s.users.some((u) => u.name.toLowerCase() === user.name.toLowerCase())
    );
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

  let statusLine: string | null = null;
  if (notice === 'applied') statusLine = t('shareApplied');
  else if (notice === 'cancelled') statusLine = t('shareCancelled');
  else if (shareMissing) statusLine = t('shareShareMissing');

  return (
    <Stack sx={{ gap: 2 }}>
      {error ? (
        <Alert severity="error" onClose={() => setError(null)}>
          {t('shareError', { message: error })}
        </Alert>
      ) : null}
      {keepAwakeError ? (
        <Alert severity="error" onClose={() => setKeepAwakeError(null)}>
          {t('shareKeepAwakeError', { message: keepAwakeError })}
        </Alert>
      ) : null}
      {status?.error ? (
        <Alert severity="warning">{t('shareStatusError', { message: status.error })}</Alert>
      ) : null}
      {warning ? <Alert severity="warning">{warning}</Alert> : null}
      {status && !status.supported ? <Alert severity="info">{t('shareWindowsOnly')}</Alert> : null}

      <SettingsGroup
        title={t('shareFolders')}
        description={t('shareFoldersHint')}
        action={
          <Button
            size="small"
            startIcon={<AddIcon />}
            disabled={!canEdit}
            onClick={() => setPickerOpen(true)}
          >
            {t('shareAddFolder')}
          </Button>
        }
      >
        {draft && shares.length === 0 && !folderTwice ? (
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
          const label = folderLabel(s.folderPath);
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
                  onChange={(e) => patchShare(s.key, { shareName: e.target.value })}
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
                            title={
                              copied === copyKey ? t('shareAddressCopied') : copyLabel
                            }
                          >
                            <IconButton
                              size="small"
                              aria-label={copyLabel}
                              disabled={!canEdit || address === null}
                              onClick={() => copyText(copyKey, address ?? '')}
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
                  onClick={() => removeShare(s.key)}
                  sx={{ mt: 1 }}
                >
                  <DeleteOutlinedIcon fontSize="small" />
                </IconButton>
              </Stack>
            </SettingsRow>
          );
        })}
      </SettingsGroup>

      <SettingsGroup
        title={t('shareUsers')}
        description={t('shareUsersHint')}
        action={
          adding ? null : (
            <Button
              size="small"
              startIcon={<AddIcon />}
              disabled={!canEdit}
              onClick={() => setAdding({ name: '', password: '' })}
            >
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
                  confirmAdd();
              }}
            >
              <Box>
                <Button
                  size="small"
                  startIcon={<CasinoIcon />}
                  onClick={generateCredentials}
                  disabled={busy}
                >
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
                  onChange={(e) => setAdding({ ...adding, name: e.target.value })}
                  size="small"
                  margin="none"
                  sx={{ minWidth: 160 }}
                />
                <TextField
                  label={t('sharePassword')}
                  type="password"
                  value={adding.password}
                  onChange={(e) => setAdding({ ...adding, password: e.target.value })}
                  size="small"
                  margin="none"
                  sx={{ minWidth: 160 }}
                  autoComplete="new-password"
                />
                <Button size="small" onClick={confirmAdd} disabled={!canAdd} sx={{ mt: 1 }}>
                  {t('add')}
                </Button>
                <Button size="small" onClick={() => setAdding(null)} sx={{ mt: 1 }}>
                  {t('cancel')}
                </Button>
              </Stack>
            </Stack>
          </SettingsRow>
        ) : null}
        {draft && users.length === 0 ? (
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
                    <Button
                      size="small"
                      disabled={!canEdit}
                      onClick={() => setEditing({ key: u.key, password: '' })}
                    >
                      {t('shareChangePassword')}
                    </Button>
                  ) : null}
                  <Tooltip title={copied === `user:${u.key}` ? t('shareUserCopied') : copyLabel}>
                    <IconButton
                      size="small"
                      aria-label={`${copyLabel} ${u.name}`}
                      disabled={!canEdit}
                      onClick={() => copyUser(u)}
                    >
                      <ContentCopyIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <IconButton
                    size="small"
                    aria-label={`${t('remove')} ${u.name}`}
                    disabled={!canEdit}
                    onClick={() => askRemoveUser(u)}
                  >
                    <DeleteOutlinedIcon fontSize="small" />
                  </IconButton>
                </Stack>
              </SettingsRow>
              {editing?.key === u.key ? (
                <SettingsRow label={`${t('sharePassword')}: ${u.name}`} fullWidth>
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                    <TextField
                      type="password"
                      value={editing.password}
                      onChange={(e) => setEditing({ key: u.key, password: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') confirmPassword();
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
                      onClick={confirmPassword}
                      disabled={editing.password === ''}
                    >
                      {t('save')}
                    </Button>
                    <Button size="small" onClick={() => setEditing(null)}>
                      {t('cancel')}
                    </Button>
                  </Stack>
                </SettingsRow>
              ) : null}
            </Fragment>
          );
        })}
      </SettingsGroup>

      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', px: 2, py: 1.5 }}>
        <Button variant="contained" size="small" onClick={submit} disabled={!canApply}>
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
            checked={keepAwake}
            onChange={(e) => toggleKeepAwake(e.target.checked)}
            disabled={!canToggleKeepAwake}
            slotProps={{ input: { 'aria-label': t('shareKeepAwake') } }}
          />
        </SettingsRow>
      </SettingsGroup>

      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        aria-labelledby="win-share-remove-user-title"
      >
        <DialogTitle id="win-share-remove-user-title">
          {t('shareRemoveUserTitle', { name: removing?.name ?? '' })}
        </DialogTitle>
        <DialogContent>
          <DialogContentText>{t('shareRemoveUserBody')}</DialogContentText>
          <Box component="ul" sx={{ my: 1, pl: 3 }}>
            {(removing?.shares ?? []).map((name) => (
              <Typography component="li" key={name}>
                {name}
              </Typography>
            ))}
          </Box>
          <DialogContentText>{t('shareRemoveUserKeep')}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRemoving(null)}>{t('cancel')}</Button>
          <Button onClick={confirmRemove} color="error" variant="contained">
            {t('remove')}
          </Button>
        </DialogActions>
      </Dialog>

      <WinShareFolderPicker
        open={pickerOpen}
        initialPath={null}
        onCancel={() => setPickerOpen(false)}
        onSelect={chooseFolder}
      />
    </Stack>
  );
}
