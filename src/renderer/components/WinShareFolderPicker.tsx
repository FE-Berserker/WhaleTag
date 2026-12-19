import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Link,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  MenuItem,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import FolderIcon from '@mui/icons-material/Folder';

import { ipcApi } from '-/services/ipc-api';
import { waitForAllowedRoots } from '-/services/allowed-roots';
import { errorMessage } from '-/services/errors';
import { joinPath, parentDir } from '-/services/path-util';
import type { RootState } from '-/reducers';
import { compareNames } from '../../shared/name-collator';
import { isListedEntryName } from '../../shared/whale-meta';
import type { DirEntry } from '../../shared/ipc-types';
import { locationContaining, sharedFolderSegments } from '../domain/shared-folder';

interface WinShareFolderPickerProps {
  open: boolean;
  /** The folder currently in the draft; the dialog opens on it when it lies inside a location. */
  initialPath: string | null;
  onCancel: () => void;
  onSelect: (path: string) => void;
}

/**
 * In-app folder picker for the Windows share (docs/22). The folder to share
 * is always chosen from one of the locations the user added, the same folders
 * the main window browses — never through a native Windows dialog. It opens on
 * the draft folder's location, walks its subfolders and hands back the folder
 * the breadcrumb shows when "Use this folder" is pressed.
 */
export default function WinShareFolderPicker({
  open,
  initialPath,
  onCancel,
  onSelect,
}: WinShareFolderPickerProps): JSX.Element {
  const { t } = useTranslation();
  const locations = useSelector((s: RootState) => s.locations.items);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [path, setPath] = useState('');
  /** null while the listing is in flight. */
  const [subfolders, setSubfolders] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Whether the start was set for the dialog's current opening. */
  const started = useRef(false);

  // Where to start when the dialog opens: the draft folder when it lies inside
  // a location, otherwise the first location's top folder. Set once per
  // opening, as soon as the locations are known — the list may still be
  // loading when the dialog opens — so that a later refresh of it does not
  // send the user back to where they started.
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    const match = initialPath ? locationContaining(locations, initialPath) : null;
    const start = match ?? locations[0];
    if (started.current || start === undefined) return;
    started.current = true;
    setLocationId(start.id);
    setPath(match && initialPath ? initialPath : start.path);
  }, [open, locations, initialPath]);

  useEffect(() => {
    if (!open || !path) return;
    let cancelled = false;
    setSubfolders(null);
    setError(null);
    void waitForAllowedRoots()
      .then(() => ipcApi.listDirectory(path))
      .then((entries) => {
        if (cancelled) return;
        setSubfolders(
          entries
            .filter((e) => e.isDirectory && isListedEntryName(e.name, false))
            .sort((a, b) => compareNames(a.name, b.name))
        );
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open, path]);

  const location = locations.find((l) => l.id === locationId) ?? null;
  const segments = location ? sharedFolderSegments(location, path) : null;
  const atTop = !location || !segments || segments.length <= 1;

  const goUp = (): void => {
    if (!atTop) setPath(parentDir(path));
  };

  const goToSegment = (index: number): void => {
    if (!location || !segments || index < 0 || index >= segments.length) return;
    // Segment 0 is the location's own top folder, which may be shared as well.
    const within = segments.slice(1, index + 1).join('\\');
    setPath(within ? joinPath(location.path, within) : location.path);
  };

  const changeLocation = (id: string): void => {
    const next = locations.find((l) => l.id === id);
    if (!next) return;
    setLocationId(id);
    setPath(next.path);
  };

  return (
    <Dialog open={open} onClose={onCancel} maxWidth="sm" fullWidth>
      <DialogTitle>{t('sharePickFolderTitle')}</DialogTitle>
      <DialogContent>
        {locations.length === 0 ? (
          <Typography color="text.secondary" sx={{ pt: 1 }}>
            {t('shareNoLocations')}
          </Typography>
        ) : (
          <Stack spacing={1.5} sx={{ pt: 0.5 }}>
            <Select
              value={locationId ?? ''}
              onChange={(e) => changeLocation(e.target.value)}
              size="small"
              fullWidth
              slotProps={{ input: { 'aria-label': t('sharePickLocation') } }}
            >
              {locations.map((l) => (
                <MenuItem key={l.id} value={l.id}>
                  {l.name}
                </MenuItem>
              ))}
            </Select>

            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minHeight: 32 }}>
              <IconButton
                size="small"
                onClick={goUp}
                disabled={atTop}
                aria-label={t('shareParentFolder')}
              >
                <ArrowUpwardIcon fontSize="small" />
              </IconButton>
              {segments ? (
                <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minWidth: 0 }}>
                  {segments.map((segment, index) => (
                    <Stack key={`${index}:${segment}`} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                      {index > 0 ? <Typography color="text.secondary">›</Typography> : null}
                      {index < segments.length - 1 ? (
                        <Link
                          component="button"
                          type="button"
                          underline="hover"
                          onClick={() => goToSegment(index)}
                          sx={{ fontSize: 'body2.fontSize', fontWeight: 'medium' }}
                        >
                          {segment}
                        </Link>
                      ) : (
                        <Typography component="span" noWrap sx={{ fontWeight: 'medium' }}>
                          {segment}
                        </Typography>
                      )}
                    </Stack>
                  ))}
                </Stack>
              ) : null}
            </Stack>

            <Box
              sx={{
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                minHeight: 240,
                maxHeight: 360,
                overflowY: 'auto',
              }}
            >
              {subfolders === null && !error ? <LinearProgress /> : null}
              {error ? (
                <Alert severity="error" sx={{ m: 1 }}>
                  {t('shareFolderReadError', { message: error })}
                </Alert>
              ) : null}
              {subfolders && subfolders.length === 0 && !error ? (
                <Typography color="text.secondary" sx={{ p: 2 }}>
                  {t('shareNoSubfolders')}
                </Typography>
              ) : null}
              <List dense disablePadding>
                {subfolders?.map((entry) => (
                  <ListItemButton key={entry.path} onClick={() => setPath(entry.path)}>
                    <ListItemIcon sx={{ minWidth: 32 }}>
                      <FolderIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary={entry.name} />
                  </ListItemButton>
                ))}
              </List>
            </Box>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>{t('cancel')}</Button>
        <Button variant="contained" onClick={() => onSelect(path)} disabled={!location || !path}>
          {t('shareSelectFolder')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
