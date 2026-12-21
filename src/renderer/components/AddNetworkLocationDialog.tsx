import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import ComputerIcon from '@mui/icons-material/Computer';
import FolderSharedIcon from '@mui/icons-material/FolderShared';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';

import type { SmbHost } from '../../shared/win-share-types';
import {
  isValidHostName,
  isValidRemoteShareName,
  parseNetworkAddress,
} from '../../shared/win-share-rules';
import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import {
  classifyConnectCode,
  connectRequestFor,
  hostLabel,
  IPC_SIGNIN_SHARE,
  shareAddressText,
  sortHosts,
} from '../domain/share-network';
import { isImeComposing } from './ime-guard';

export interface AddNetworkLocationDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called once the share opened with the given account. */
  onAdd: (name: string, path: string) => void;
}

/** What the typed computer answered when its shares were listed. */
type ShareList =
  | { kind: 'listed'; shares: { name: string; comment: string }[] }
  | { kind: 'credentials' }
  | { kind: 'failed'; message: string };

/** One message per kind of refusal; unknown codes keep their number so it can be looked up. */
function problemText(t: TFunction, code: number, detail?: string): string {
  switch (classifyConnectCode(code)) {
    case 'Credentials':
      return t('shareErrCredentials');
    case 'SessionConflict':
      return t('shareErrSessionConflict');
    case 'Denied':
      return t('shareErrDenied');
    case 'NotFound':
      return t('shareErrNotFound');
    case 'Unreachable':
      return t('shareErrUnreachable');
    case 'Account':
      return t('shareErrAccount');
    default: {
      const summary = t('shareErrUnknown', { code });
      return detail ? `${summary} ${detail}` : summary;
    }
  }
}

/**
 * Add a folder another computer shares as a location (docs/22): find the
 * computer in the local network or type its address, open it with the
 * account the sharing person handed out, then add it like a local folder.
 * The password goes to Windows once; with "remember" it lives on in
 * Windows Credential Manager, never in WhaleTag.
 */
export default function AddNetworkLocationDialog({
  open,
  onClose,
  onAdd,
}: AddNetworkLocationDialogProps) {
  const { t } = useTranslation();
  const [hosts, setHosts] = useState<SmbHost[] | null>(null);
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [shareList, setShareList] = useState<ShareList | null>(null);
  const [listing, setListing] = useState(false);
  const [busy, setBusy] = useState(false);
  /** `conflict` offers to drop the old sessions (Windows error 1219) and try again. */
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  /** Identifies the listing in flight so a stale answer is dropped. */
  const listingRequest = useRef(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setHosts(null);
    setShareList(null);
    setListing(false);
    setAddress('');
    setName('');
    setUserName('');
    setPassword('');
    setShowPassword(false);
    setRemember(true);
    setBusy(false);
    setError(null);
    void ipcApi
      .discoverShareHosts()
      .then((found) => {
        if (!cancelled) setHosts(sortHosts(found));
      })
      .catch(() => {
        if (!cancelled) setHosts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const parsed = parseNetworkAddress(address);
  const host = parsed && isValidHostName(parsed.host) ? parsed.host : null;
  const share = parsed?.share ?? '';
  const shareValid = share !== '' && isValidRemoteShareName(share);
  const addressReady = host !== null && shareValid;
  const hasCredentials = userName.trim() !== '' || password !== '';

  /** Lists the shares of a computer, signing in with the typed account first when asked to. */
  const loadShares = async (target: string, withCredentials: boolean): Promise<void> => {
    const id = ++listingRequest.current;
    const current = (): boolean => listingRequest.current === id;
    setListing(true);
    setError(null);
    setShareList(null);
    try {
      if (withCredentials) {
        const signedIn = await ipcApi.connectShare({
          host: target,
          share: IPC_SIGNIN_SHARE,
          userName: userName.trim(),
          password,
          remember,
          force: false,
        });
        if (!current()) return;
        if (!signedIn.ok) {
          setShareList({ kind: 'failed', message: problemText(t, signedIn.code, signedIn.message) });
          return;
        }
      }
      const listed = await ipcApi.listRemoteShares(target);
      if (!current()) return;
      setShareList(
        !listed.ok
          ? listed.needsCredentials
            ? { kind: 'credentials' }
            : { kind: 'failed', message: problemText(t, listed.code, listed.message) }
          : { kind: 'listed', shares: listed.shares }
      );
    } catch (e) {
      if (current()) setShareList({ kind: 'failed', message: errorMessage(e) });
    } finally {
      if (current()) setListing(false);
    }
  };

  // Lists the shares whenever another computer is named; typing the share
  // name does not ask again.
  useEffect(() => {
    if (!open || host === null) return;
    void loadShares(host, false);
    const counter = listingRequest;
    return () => {
      counter.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, host]);

  const chooseHost = (found: SmbHost): void => {
    setAddress(shareAddressText(found.name ?? found.address, null));
    setError(null);
  };

  const chooseShare = (shareName: string): void => {
    if (host === null) return;
    setAddress(shareAddressText(host, shareName));
    // The location name follows the share for as long as the user has not typed over it.
    if (name.trim() === '' || name.trim() === share) setName(shareName);
    setError(null);
  };

  const changeAddress = (value: string): void => {
    const nextShare = parseNetworkAddress(value)?.share ?? '';
    if (name.trim() === '' || name.trim() === share) setName(nextShare);
    setAddress(value);
    setError(null);
  };

  const submit = async (force: boolean): Promise<void> => {
    if (host === null || !shareValid) return;
    const req = connectRequestFor(
      address,
      { userName, password, remember },
      force
    );
    if (!req) return;
    setBusy(true);
    setError(null);
    try {
      const result = await ipcApi.connectShare(req);
      if (result.ok) {
        // Windows kept the credentials it already had for that computer. The
        // location is added all the same; the dialog closes with it, so the
        // word goes out as an app notice rather than an alert in here.
        if (result.credentialConflict) {
          notifyApp(
            t('shareConnectCredentialConflict', { account: result.credentialConflict }),
            'info'
          );
        }
        onAdd(name.trim() || share, shareAddressText(host, share));
        return;
      }
      // The user declined the native prompt for closing the other
      // connections: the conflict stays on screen, nothing was changed.
      if (result.cancelled) return;
      setError({
        message: problemText(t, result.code, result.message),
        conflict: classifyConnectCode(result.code) === 'SessionConflict',
      });
    } catch (e) {
      setError({ message: errorMessage(e), conflict: false });
    } finally {
      setBusy(false);
    }
  };

  const typedShareNotListed =
    shareValid &&
    !(shareList?.kind === 'listed' && shareList.shares.some((s) => s.name === share));

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('addNetworkLocation')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {t('addNetworkLocationHint')}
          </Typography>

          <Stack spacing={0.5}>
            <Typography variant="overline" color="text.secondary">
              {t('networkHosts')}
            </Typography>
            {hosts === null ? (
              <Stack spacing={0.5}>
                <Typography variant="body2" color="text.secondary">
                  {t('networkSearching')}
                </Typography>
                <LinearProgress />
              </Stack>
            ) : hosts.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                {t('networkNoHosts')}
              </Typography>
            ) : (
              <Stack
                component="nav"
                aria-label={t('networkHosts')}
                sx={{
                  maxHeight: 140,
                  overflowY: 'auto',
                  border: 1,
                  borderColor: 'divider',
                  borderRadius: 1,
                }}
              >
                {hosts.map((found) => (
                  <ListItemButton
                    key={found.address}
                    dense
                    selected={host !== null && (host === found.name || host === found.address)}
                    onClick={() => chooseHost(found)}
                  >
                    <ListItemIcon>
                      <ComputerIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary={hostLabel(found)} />
                  </ListItemButton>
                ))}
              </Stack>
            )}
          </Stack>

          <TextField
            label={t('sharePath')}
            value={address}
            size="small"
            fullWidth
            placeholder="\\\\COMPUTER\\Share"
            error={error !== null}
            onChange={(e) => changeAddress(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter' && addressReady) {
                e.preventDefault();
                void submit(false);
              }
            }}
          />

          {host !== null && listing ? <LinearProgress /> : null}
          {host !== null && !listing && shareList?.kind === 'listed' ? (
            <Stack
              component="nav"
              aria-label={t('networkShares', { host })}
              sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}
            >
              {shareList.shares.length === 0 && !typedShareNotListed ? (
                <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
                  {t('networkNoShares')}
                </Typography>
              ) : null}
              {shareList.shares.map((s) => (
                <ListItemButton
                  key={s.name}
                  dense
                  selected={s.name === share}
                  onClick={() => chooseShare(s.name)}
                >
                  <ListItemIcon>
                    <FolderSharedIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary={s.name} secondary={s.comment || undefined} />
                </ListItemButton>
              ))}
              {typedShareNotListed ? (
                <ListItemButton dense selected>
                  <ListItemIcon>
                    <FolderSharedIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary={share} secondary={t('networkTypedShare')} />
                </ListItemButton>
              ) : null}
            </Stack>
          ) : null}
          {host !== null && !listing && shareList?.kind === 'credentials' ? (
            <Alert
              severity="info"
              action={
                <Button
                  size="small"
                  disabled={!hasCredentials}
                  onClick={() => void loadShares(host, true)}
                >
                  {t('networkListShares')}
                </Button>
              }
            >
              {t('networkNeedsCredentials')}
            </Alert>
          ) : null}
          {host !== null && !listing && shareList?.kind === 'failed' ? (
            <Alert severity="warning">{shareList.message}</Alert>
          ) : null}

          <TextField
            label={t('locationName')}
            value={name}
            size="small"
            fullWidth
            onChange={(e) => setName(e.target.value)}
          />

          <Stack spacing={1}>
            <Typography variant="overline" color="text.secondary">
              {t('networkCredentials')}
            </Typography>
            <TextField
              label={t('shareUsername')}
              value={userName}
              size="small"
              fullWidth
              autoComplete="username"
              onChange={(e) => setUserName(e.target.value)}
            />
            <TextField
              label={t('sharePassword')}
              type={showPassword ? 'text' : 'password'}
              value={password}
              size="small"
              fullWidth
              autoComplete="current-password"
              onChange={(e) => setPassword(e.target.value)}
              slotProps={{
                input: {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        size="small"
                        aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                        onClick={() => setShowPassword((v) => !v)}
                      >
                        {showPassword ? (
                          <VisibilityOffIcon fontSize="small" />
                        ) : (
                          <VisibilityIcon fontSize="small" />
                        )}
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
              }
              label={t('networkRemember')}
            />
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1.5 }}>
              {t('networkRememberHint')}
            </Typography>
          </Stack>

          {error ? (
            <Alert
              severity="error"
              action={
                error.conflict ? (
                  <Button
                    size="small"
                    color="inherit"
                    disabled={busy}
                    onClick={() => void submit(true)}
                  >
                    {t('networkRetryForce')}
                  </Button>
                ) : undefined
              }
            >
              {error.message}
            </Alert>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button
          variant="contained"
          disabled={busy || !addressReady}
          onClick={() => void submit(false)}
        >
          {t('add')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
