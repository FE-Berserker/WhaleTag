import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  ListItemText,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';
import FolderSharedIcon from '@mui/icons-material/FolderShared';
import GroupsIcon from '@mui/icons-material/Groups';
import SettingsIcon from '@mui/icons-material/Settings';

import type { WhaleLocation } from '../../shared/ipc-types';
import type {
  ShareBoard as ShareBoardData,
  ShareBoardShare,
  WinSharePermission,
  WinShareStatus,
  WinShareUser,
} from '../../shared/win-share-types';
import { ipcApi } from '-/services/ipc-api';
import { errorMessage } from '-/services/errors';
import { basename } from '-/services/path-util';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { formatShareCredentials, knownSharePassword } from '../domain/share-credentials';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';
import { staysInsideShare } from '../domain/share-mentions';
import { sharedFolderSegments } from '../domain/shared-folder';
import { SettingsGroup, SettingsRow } from './settings/primitives';
import ShareMessages from './ShareMessages';
import { useSettingsDialog } from './SettingsDialogProvider';

/**
 * The two access levels a share can grant, each spelling out what the
 * account may do, so the choice reads as the user's permission. Returned as
 * items rather than wrapped in a component: the Select only recognises
 * options that are its own children.
 */
function permissionMenuItems(t: TFunction) {
  return [
    <MenuItem key="read" value="read">
      <ListItemText
        primary={t('sharePermissionRead')}
        secondary={t('sharePermissionReadHint')}
      />
    </MenuItem>,
    <MenuItem key="change" value="change">
      <ListItemText
        primary={t('sharePermissionChange')}
        secondary={t('sharePermissionChangeHint')}
      />
    </MenuItem>,
  ];
}

/** The field of a permission select shows the level alone; the menu adds what it lets the account do. */
function permissionLabel(t: TFunction, value: WinSharePermission): string {
  return value === 'read' ? t('sharePermissionRead') : t('sharePermissionChange');
}

interface FactProps {
  label: string;
  /** Offered when the value can be copied; `key` names the copy feedback. */
  copy?:
    | { key: string; text: string; idleLabel: string; copiedLabel: string }
    | undefined;
  copied?: string | null;
  onCopy?: (key: string, text: string) => void;
  children: ReactNode;
}

/** One figure of the overview row: a caption, its value and an optional copy button. */
function Fact({ label, copy, copied, onCopy, children }: FactProps) {
  const copyButton =
    copy && onCopy ? (
      <Tooltip title={copied === copy.key ? copy.copiedLabel : copy.idleLabel}>
        <IconButton
          size="small"
          aria-label={copy.idleLabel}
          onClick={() => onCopy(copy.key, copy.text)}
        >
          <ContentCopyIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    ) : null;
  return (
    <Paper variant="outlined" sx={{ flex: '1 1 220px', minWidth: 0, px: 2, py: 1.5 }}>
      <Typography
        variant="caption"
        color="text.secondary"
        component="div"
        sx={{ fontWeight: 500 }}
      >
        {label}
      </Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
        <Box sx={{ minWidth: 0, wordBreak: 'break-all' }}>{children}</Box>
        {copyButton}
      </Box>
    </Paper>
  );
}

function sameAccess(a: WinShareUser[], b: WinShareUser[]): boolean {
  return (
    a.length === b.length &&
    a.every((u, i) => u.name === b[i].name && u.permission === b[i].permission)
  );
}

interface SharedFolderBoardProps {
  location: WhaleLocation;
  /** One of the location's shared folders, with the snapshot it was read with. */
  share: ShareBoardShare;
  status: WinShareStatus;
  /** The key of the value whose copy button says "copied" right now. */
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}

/**
 * The page of one shared folder, for whoever shares it (docs/22 §6.2): the
 * state of the share, the address to hand out, and who may open it. The
 * people come from the computer's share users (Settings › Folder sharing
 * adds and removes them); who may open this folder is a draft here, applied
 * with one button that raises one administrator prompt.
 */
function SharedFolderBoard({
  location,
  share,
  status,
  copied,
  onCopy,
}: SharedFolderBoardProps) {
  const { t } = useTranslation();
  const { openDialog } = useSettingsDialog();
  const persisted = status.config.shares[share.index]?.users;
  const actual = status.actual[share.index] ?? null;
  const shareName =
    status.config.shares[share.index]?.shareName ?? share.descriptor?.shareName ?? '';
  const [access, setAccess] = useState<WinShareUser[]>(persisted ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<'applied' | 'cancelled' | null>(null);
  /** Windows took the changes, but the share description could not be written. */
  const [warning, setWarning] = useState<string | null>(null);
  /** The "add users" dialog: who is ticked, and with what permission they come in. */
  const [picker, setPicker] = useState<{
    chosen: string[];
    permission: WinSharePermission;
  } | null>(null);

  // The draft follows what was applied: the board is read again after every
  // apply (one from the settings page included), which hands over the new list.
  useEffect(() => {
    setAccess(persisted ?? []);
  }, [persisted]);

  const segments = sharedFolderSegments(location, share.folderPath);
  const folderLabel = segments ? segments.join(' › ') : share.folderPath;
  const address =
    share.descriptor?.address ??
    (status.computerName && shareName ? `\\\\${status.computerName}\\${shareName}` : null);
  const dirty = persisted !== undefined && !sameAccess(access, persisted);
  const pool = status.config.users.map((u) => u.name);
  const has = (name: string): boolean =>
    access.some((u) => u.name.toLowerCase() === name.toLowerCase());
  // Who the "add users" dialog offers: the share users that are not in this share yet.
  const candidates = pool.filter((name) => !has(name));

  const confirmAdd = (): void => {
    if (!picker) return;
    // Somebody may have joined or left the pool while the dialog was open.
    const chosen = picker.chosen.filter((name) => pool.some((p) => p === name) && !has(name));
    const { permission } = picker;
    if (chosen.length > 0) {
      setAccess((a) => [...a, ...chosen.map((name) => ({ name, permission }))]);
    }
    setPicker(null);
  };

  const openSettings = (): void => {
    setPicker(null);
    openDialog({ section: 'share' });
  };

  const apply = (): void => {
    if (!dirty || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    void ipcApi
      .applyWinShare({ kind: 'access', folderPath: share.folderPath, users: access })
      .then((r) => {
        if (!r.cancelled) {
          // The sidebar, the settings page and this board read again what Windows has.
          window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
          setWarning(r.warning);
        }
        // A declined prompt keeps the draft, so "Apply" can simply be pressed again.
        setNotice(r.cancelled ? 'cancelled' : 'applied');
      })
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };

  const applyHint =
    notice === 'applied'
      ? t('shareApplied')
      : notice === 'cancelled'
        ? t('shareCancelled')
        : t('shareUacHint');
  // Applying from here also recreates a share Windows has lost and writes its
  // description, so "Apply" is live for those even with no change to the list
  // (as it is in the settings).
  const needsApply = actual === null || !share.descriptor;
  const addressCopy = address
    ? {
        key: `address:${share.index}`,
        text: address,
        idleLabel: t('shareCopyAddress'),
        copiedLabel: t('shareAddressCopied'),
      }
    : undefined;

  return (
    <>
      {error ? (
        <Alert severity="error" onClose={() => setError(null)}>
          {t('shareError', { message: error })}
        </Alert>
      ) : null}
      {warning ? <Alert severity="warning">{warning}</Alert> : null}
      {actual === null ? <Alert severity="warning">{t('shareShareMissing')}</Alert> : null}
      {actual !== null && !share.descriptor ? (
        <Alert severity="warning">{t('shareBoardDescriptorMissing')}</Alert>
      ) : null}

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'stretch' }}>
        <Fact label={t('shareBoardFolder')}>
          <Typography variant="body2">{folderLabel}</Typography>
        </Fact>
        <Fact label={t('shareBoardStatus')}>
          <Typography variant="body2">
            {actual === null
              ? t('shareBoardNoShare')
              : share.descriptor
                ? t('shareBoardInUse')
                : t('shareBoardWorksOnly')}
          </Typography>
        </Fact>
        {address ? (
          <Fact label={t('sharePath')} copy={addressCopy} copied={copied} onCopy={onCopy}>
            <Typography sx={{ fontFamily: 'monospace' }}>{address}</Typography>
          </Fact>
        ) : null}
      </Box>

      <SettingsGroup
        title={t('shareAccessUsers')}
        description={t('shareAccessHint')}
        action={
          <Button
            size="small"
            startIcon={<AddIcon />}
            disabled={busy}
            onClick={() => setPicker({ chosen: [], permission: 'read' })}
          >
            {t('shareAddUser')}
          </Button>
        }
      >
        {access.length === 0 ? (
          <SettingsRow
            label={
              <Typography variant="caption" color="text.secondary">
                {t('shareNoAccess')}
              </Typography>
            }
          />
        ) : null}
        {access.map((u) => {
          const account = status.accounts.find(
            (a) => a.name.toLowerCase() === u.name.toLowerCase()
          );
          const knownPassword = knownSharePassword(u.name);
          const copyLabel =
            knownPassword !== null ? t('shareCopyUser') : t('shareCopyUserName');
          return (
            <SettingsRow
              key={u.name}
              label={u.name}
              hint={
                account && !account.exists
                  ? t('shareBoardAccountMissing')
                  : account && !account.enabled
                    ? t('shareBoardAccountDisabled')
                    : undefined
              }
              align="start"
            >
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <FormControl size="small" sx={{ minWidth: 160 }}>
                  <InputLabel htmlFor={`share-access-${share.index}-${u.name}`}>
                    {t('sharePermission')}
                  </InputLabel>
                  <Select<WinSharePermission>
                    label={t('sharePermission')}
                    value={u.permission}
                    renderValue={(value) => permissionLabel(t, value)}
                    onChange={(e) => {
                      const permission = e.target.value as WinSharePermission;
                      setAccess((a) =>
                        a.map((x) => (x.name === u.name ? { ...x, permission } : x))
                      );
                    }}
                    size="small"
                    disabled={busy}
                    slotProps={{
                      input: {
                        id: `share-access-${share.index}-${u.name}`,
                        'aria-label': `${t('sharePermission')} ${u.name}`,
                      },
                    }}
                  >
                    {permissionMenuItems(t)}
                  </Select>
                </FormControl>
                <Tooltip title={copied === `user:${u.name}` ? t('shareUserCopied') : copyLabel}>
                  <IconButton
                    size="small"
                    aria-label={`${copyLabel} ${u.name}`}
                    onClick={() =>
                      onCopy(
                        `user:${u.name}`,
                        formatShareCredentials({
                          heading: t('shareCopyHeading'),
                          addressLabel: t('sharePath'),
                          userLabel: t('shareUsername'),
                          passwordLabel: t('sharePassword'),
                          address,
                          name: u.name,
                          password: knownPassword,
                        })
                      )
                    }
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title={t('remove')}>
                  <IconButton
                    size="small"
                    aria-label={`${t('remove')} ${u.name}`}
                    disabled={busy}
                    onClick={() => setAccess((a) => a.filter((x) => x.name !== u.name))}
                  >
                    <DeleteOutlinedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </SettingsRow>
          );
        })}
        <SettingsRow
          label={
            <Typography variant="caption" color="text.secondary">
              {applyHint}
            </Typography>
          }
        >
          <Button
            variant="contained"
            size="small"
            onClick={apply}
            disabled={!(dirty || needsApply) || busy}
          >
            {busy ? t('shareApplying') : t('shareApply')}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      {picker ? (
        <Dialog
          open
          onClose={() => setPicker(null)}
          aria-labelledby={`share-add-access-title-${share.index}`}
        >
          <DialogTitle id={`share-add-access-title-${share.index}`}>
            {t('shareAddUser')}
          </DialogTitle>
          <DialogContent>
            {candidates.length === 0 ? (
              <DialogContentText>
                {pool.length === 0 ? t('shareAccessPoolEmpty') : t('shareAccessAllIn')}
              </DialogContentText>
            ) : (
              <Stack>
                {candidates.map((name) => (
                  <FormControlLabel
                    key={name}
                    control={
                      <Checkbox
                        checked={picker.chosen.includes(name)}
                        onChange={(_, checked) =>
                          setPicker(
                            checked
                              ? { ...picker, chosen: [...picker.chosen, name] }
                              : {
                                  ...picker,
                                  chosen: picker.chosen.filter((c) => c !== name),
                                }
                          )
                        }
                      />
                    }
                    label={name}
                  />
                ))}
                <FormControl size="small" sx={{ mt: 1, minWidth: 200 }}>
                  <InputLabel htmlFor={`share-add-permission-${share.index}`}>
                    {t('sharePermission')}
                  </InputLabel>
                  <Select<WinSharePermission>
                    label={t('sharePermission')}
                    value={picker.permission}
                    renderValue={(value) => permissionLabel(t, value)}
                    onChange={(e) => {
                      const permission = e.target.value as WinSharePermission;
                      setPicker({ ...picker, permission });
                    }}
                    size="small"
                    slotProps={{
                      input: {
                        id: `share-add-permission-${share.index}`,
                        'aria-label': t('sharePermission'),
                      },
                    }}
                  >
                    {permissionMenuItems(t)}
                  </Select>
                </FormControl>
              </Stack>
            )}
          </DialogContent>
          <DialogActions>
            {pool.length === 0 ? (
              <Button onClick={openSettings}>{t('shareBoardOpenSettings')}</Button>
            ) : null}
            <Button onClick={() => setPicker(null)}>{t('cancel')}</Button>
            <Button variant="contained" disabled={picker.chosen.length === 0} onClick={confirmAdd}>
              {t('add')}
            </Button>
          </DialogActions>
        </Dialog>
      ) : null}
    </>
  );
}

interface ShareBoardProps {
  location: WhaleLocation;
}

/**
 * Share board of a location (docs/22 §6.2): the "workbench" perspective of
 * the file area, one view beside list / grid / gallery / … that FileList
 * offers for a location that takes part in a share. The two sides of a share
 * read different pages: whoever shares the folder gets a page for each
 * shared folder the location holds (state, address, who may open it);
 * whoever opens somebody else's share sees who shares it and whether this
 * account may write there.
 */
export default function ShareBoard({ location }: ShareBoardProps) {
  const { t } = useTranslation();
  const { openDialog } = useSettingsDialog();
  const { setViewMode } = useDirectoryUI();
  const { navigateTo } = useCurrentLocationContext();
  const [board, setBoard] = useState<ShareBoardData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  /** The location the page shows; another one starts blank, the same one is only read again. */
  const shownPath = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const admin = board?.role === 'admin' ? board : null;
  const member = board?.role === 'member' ? board : null;
  // The messages belong to the location, which lies in the location's first shared folder.
  const shareRoot = admin?.shares[0]?.folderPath ?? location.path;

  // "Show in list" on a message's file: the list view of this folder, at the
  // file's folder. The path is what the message file says, joined onto the
  // share: it goes nowhere unless it stays inside the shared folder.
  const showInList = useCallback(
    (absolutePath: string): void => {
      if (!staysInsideShare(shareRoot, absolutePath)) {
        setError(t('shareBoardFileOutside'));
        return;
      }
      setViewMode('list');
      void ipcApi
        .parentDir(absolutePath)
        .then(navigateTo)
        .catch((e: unknown) => setError(errorMessage(e)));
    },
    [navigateTo, setViewMode, shareRoot, t]
  );

  useEffect(() => {
    let cancelled = false;
    if (shownPath.current !== location.path) {
      shownPath.current = location.path;
      setBoard(null);
      setLoaded(false);
      setError(null);
      setCopied(null);
    }
    // The same location read again keeps its page until the new one arrives,
    // so what the page says about the last apply is not wiped.
    void ipcApi
      .getShareBoard(location.path)
      .then((b) => {
        if (cancelled) return;
        setBoard(b);
        setLoaded(true);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [location.path, attempt]);

  // The page stays mounted under the settings dialog: read the board again
  // once sharing was applied so it does not show the state from before.
  useEffect(() => {
    const readAgain = (): void => setAttempt((n) => n + 1);
    window.addEventListener(SHARE_CHANGED_EVENT, readAgain);
    return () => window.removeEventListener(SHARE_CHANGED_EVENT, readAgain);
  }, []);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const copy = (key: string, text: string): void => {
    if (!navigator.clipboard) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(key);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(null), 1500);
      })
      .catch((e: unknown) => setError(errorMessage(e)));
  };

  return (
    <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: 3 }} data-testid="share-board">
      <Stack spacing={2.5}>
        <Stack
          direction="row"
          spacing={2}
          sx={{
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
          }}
        >
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
            {member ? (
              <GroupsIcon color="primary" />
            ) : (
              <FolderSharedIcon color="primary" />
            )}
            <Typography variant="h6" component="h1">
              {t('workbenchTitle', { name: location.name })}
            </Typography>
            {board ? (
              <Chip
                size="small"
                variant="outlined"
                label={member ? t('shareBoardRoleMember') : t('shareBoardRoleAdmin')}
              />
            ) : null}
          </Stack>
          {admin ? (
            <Button
              size="small"
              startIcon={<SettingsIcon />}
              onClick={() => openDialog({ section: 'share' })}
            >
              {t('shareBoardOpenSettings')}
            </Button>
          ) : null}
        </Stack>

        {error ? (
          <Alert severity="error" onClose={() => setError(null)}>
            {t('shareBoardError', { message: error })}
          </Alert>
        ) : null}

        {admin ? (
          <>
            {admin.status.error ? (
              <Alert severity="warning">
                {t('shareStatusError', { message: admin.status.error })}
              </Alert>
            ) : null}
            {admin.shares.map((share, i) => (
              <Fragment key={share.folderPath}>
                {/* One card per share; the line keeps a card's warnings with it. */}
                {i > 0 ? <Divider flexItem /> : null}
                <SharedFolderBoard
                  location={location}
                  share={share}
                  status={admin.status}
                  copied={copied}
                  onCopy={copy}
                />
              </Fragment>
            ))}
          </>
        ) : null}

        {member ? (
          <>
            <Box
              sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'stretch' }}
            >
              <Fact
                label={t('sharePath')}
                copy={{
                  key: 'address',
                  text: member.descriptor.address,
                  idleLabel: t('shareCopyAddress'),
                  copiedLabel: t('shareAddressCopied'),
                }}
                copied={copied}
                onCopy={copy}
              >
                <Typography sx={{ fontFamily: 'monospace' }}>{member.descriptor.address}</Typography>
              </Fact>
              <Fact label={t('shareBoardSharedBy')}>
                <Typography variant="body2">
                  {member.descriptor.owner} ·{' '}
                  {new Date(member.descriptor.createdAt).toLocaleString()}
                </Typography>
              </Fact>
              {member.canWrite !== null ? (
                <Fact label={t('sharePermission')}>
                  <Typography variant="body2">
                    {member.canWrite ? t('shareBoardCanWrite') : t('shareBoardReadOnly')}
                  </Typography>
                </Fact>
              ) : null}
            </Box>
            <Box>
              <Typography variant="body2" color="text.secondary">
                {t('shareBoardMemberHint')}
              </Typography>
            </Box>
          </>
        ) : null}

        {/* Below either page: what the people of the share say to each other (docs/22 §8). */}
        {admin && admin.shares.length > 1 ? (
          <Typography variant="body2" color="text.secondary">
            {t('shareBoardMessagesOf', {
              name: admin.shares[0]?.descriptor?.shareName ?? basename(admin.shares[0]?.folderPath ?? ''),
            })}
          </Typography>
        ) : null}
        {admin || member ? (
          <ShareMessages
            key={location.path}
            location={location}
            shareRoot={shareRoot}
            onShowInList={showInList}
          />
        ) : null}

        {loaded && !board && !admin && !member ? (
          <Typography variant="body2" color="text.secondary">
            {t('shareBoardNone')}
          </Typography>
        ) : null}
      </Stack>
    </Box>
  );
}
