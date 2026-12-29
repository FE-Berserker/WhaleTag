import { useLayoutEffect, useRef, useState } from 'react';
import { useDispatch, useSelector, useStore } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, IconButton, List, ListItemButton, ListItemIcon, ListItemText, Menu,
  MenuItem, Radio, RadioGroup, Tooltip, Typography,
} from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderSpecialOutlinedIcon from '@mui/icons-material/FolderSpecialOutlined';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';

import type { RootState } from '-/reducers';
import {
  isCollectionBound, relinkSmartCollection, removeSmartCollection,
  selectCollectionRecovery, selectSmartCollections, type SmartCollection,
} from '-/reducers/savedsearches';
import { pendingCount } from '-/domain/collection-recovery';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useOpenSmartCollection } from '-/hooks/SmartCollectionContext';
import { waitForAllowedRoots } from '-/services/allowed-roots';
import { ipcApi } from '-/services/ipc-api';
import type { WhaleLocation } from '../../shared/ipc-types';
import { useConfirm } from './ConfirmDialogProvider';

interface Relink {
  collection: SmartCollection;
  unavailable: boolean;
  target?: WhaleLocation;
}

/** An explicit location choice is required even when only one other root exists. */
export default function SmartCollectionList() {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const confirm = useConfirm();
  const openCollection = useOpenSmartCollection();
  const collections = useSelector(selectSmartCollections);
  const savedsearches = useSelector((s: RootState) => s.savedsearches);
  const locations = useSelector((s: RootState) => s.locations.items);
  const { currentDirectoryPath, currentLocation } = useCurrentLocationContext();
  const [collapsed, setCollapsed] = useState(false);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; collection: SmartCollection } | null>(null);
  const [relink, setRelink] = useState<Relink | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const request = useRef<symbol | null>(null);

  // A slow network root must not take over after another navigation, a
  // different collection click, dismissal of the dialog or an unmount.
  useLayoutEffect(() => {
    setBusy(null);
    return () => { request.current = null; };
  }, [currentDirectoryPath, currentLocation?.id]);
  function cancel() {
    request.current = null;
    setBusy(null);
  }

  async function checkRoot(collection: SmartCollection, location: WhaleLocation, change: boolean) {
    const token = Symbol();
    request.current = token;
    const registered = () => store.getState().locations.items.some(
      (l) => l.id === location.id && l.path === location.path
    );
    setBusy(collection.id);
    let available = false;
    try {
      await waitForAllowedRoots();
      if (token !== request.current) return;
      if (registered()) available = await ipcApi.checkLocationRoot(location.path);
    } catch (error) {
      console.warn('[collections] location check failed', error);
    }
    if (token !== request.current) return;
    setBusy(null);
    if (!selectSmartCollections(store.getState()).includes(collection)) return;
    if (!available || !registered()) {
      setRelink({ collection, unavailable: true });
      return;
    }
    if (change) {
      dispatch(relinkSmartCollection(collection.id, location.id, location.path));
      setRelink(null);
    } else {
      openCollection(collection);
    }
  }

  async function remove(collection: SmartCollection) {
    setMenu(null);
    if (await confirm({
      message: t('confirmDeleteCollection', { name: collection.name }),
      confirmLabel: t('deleteCollection'),
      danger: true,
    }) && selectSmartCollections(store.getState()).includes(collection)) {
      dispatch(removeSmartCollection(collection.id));
    }
  }

  if (!collections.length) return null;
  const closeRelink = () => {
    cancel();
    setRelink(null);
  };
  const target = relink?.target && locations.includes(relink.target) ? relink.target : null;
  return (
    <Box
      data-smart-collections
      sx={{
        display: 'flex', flexDirection: 'column', borderTop: 1, borderColor: 'divider',
        maxHeight: '55%', minHeight: 0,
      }}
    >
      <ListItemButton
        dense
        aria-expanded={!collapsed}
        onClick={() => { cancel(); setCollapsed(!collapsed); }}
        sx={{ px: 1, py: 0, minHeight: 32, flexShrink: 0, color: 'text.secondary' }}
      >
        {collapsed ? <ChevronRightIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
        <Typography variant="overline" sx={{ ml: 0.5 }}>{t('smartCollections')}</Typography>
      </ListItemButton>
      {!collapsed && (
        <List dense disablePadding component="div" sx={{ overflowY: 'auto' }}>
          {collections.map((collection) => {
            const location = locations.find((l) => isCollectionBound(collection, l));
            const pending = selectCollectionRecovery({ savedsearches }, collection);
            const source = location?.name ?? t('relinkCollection');
            const checking = busy === collection.id;
            return (
              <Box key={collection.id} sx={{ display: 'flex', alignItems: 'center' }}>
                <ListItemButton
                  title={collection.rootPath}
                  aria-busy={checking}
                  disabled={checking}
                  onClick={() => {
                    if (location) void checkRoot(collection, location, false);
                    else {
                      cancel();
                      setRelink({ collection, unavailable: true });
                    }
                  }}
                  sx={{ minWidth: 0, py: 0.25, pr: 0.5 }}
                >
                  <ListItemIcon sx={{ minWidth: 32 }}>
                    {checking ? <CircularProgress size={18} aria-label={t('loading')} />
                      : location ? <FolderSpecialOutlinedIcon fontSize="small" color="primary" />
                        : <LinkOffIcon fontSize="small" color="warning" />}
                  </ListItemIcon>
                  <ListItemText
                    primary={collection.name}
                    secondary={pending
                      ? t('collectionTagPending', { count: pendingCount(pending) }) + ' · ' + source
                      : source}
                    slotProps={{
                      primary: { noWrap: true },
                      secondary: { noWrap: true, sx: { fontSize: 11 } },
                    }}
                  />
                </ListItemButton>
                <Tooltip title={t('moreActions')}>
                  <IconButton
                    size="small"
                    aria-label={t('collectionActions', { name: collection.name })}
                    aria-haspopup="menu"
                    aria-expanded={menu?.collection === collection}
                    sx={{ mr: 0.5 }}
                    onClick={(event) => {
                      cancel();
                      setMenu({ anchor: event.currentTarget, collection });
                    }}
                  >
                    <MoreHorizIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Box>
            );
          })}
        </List>
      )}
      <Menu
        anchorEl={menu?.anchor}
        open={!!menu && collections.includes(menu.collection)}
        onClose={() => setMenu(null)}
        slotProps={{ list: { dense: true } }}
      >
        <MenuItem onClick={() => {
          if (menu) setRelink({ collection: menu.collection, unavailable: false });
          setMenu(null);
        }}>
          {t('relinkCollection')}
        </MenuItem>
        <MenuItem onClick={() => { if (menu) void remove(menu.collection); }} sx={{ color: 'error.main' }}>
          {t('deleteCollection')}
        </MenuItem>
      </Menu>
      <Dialog
        fullWidth maxWidth="xs" open={!!relink && collections.includes(relink.collection)}
        onClose={closeRelink}
      >
        <DialogTitle>{t('relinkCollection')}</DialogTitle>
        <DialogContent sx={{ overflowWrap: 'anywhere' }}>
          <Typography variant="subtitle2">{relink?.collection.name}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {relink?.collection.rootPath}
          </Typography>
          {relink?.unavailable && <Alert severity="warning">{t('collectionUnavailable')}</Alert>}
          {locations.length === 0 ? (
            <Typography sx={{ mt: 1 }}>{t('noLocationsHint')}</Typography>
          ) : (
            <RadioGroup aria-label={t('locations')} value={target?.id ?? ''}>
              {locations.map((location) => (
                <FormControlLabel
                  key={location.id}
                  value={location.id}
                  control={<Radio />}
                  disabled={!!busy}
                  disableTypography
                  onChange={() => relink && setRelink({ ...relink, target: location, unavailable: false })}
                  label={<ListItemText primary={location.name} secondary={location.path} />}
                />
              ))}
            </RadioGroup>
          )}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={closeRelink}>{t('cancel')}</Button>
          <Button
            variant="contained"
            disabled={!target || !!busy}
            onClick={() => {
              if (relink && target) void checkRoot(relink.collection, target, true);
            }}
          >
            {busy ? t('loading') : t('relinkCollection')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
