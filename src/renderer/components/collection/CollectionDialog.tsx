import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector, useStore } from 'react-redux';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogTitle, IconButton, LinearProgress,
  MenuItem, Select, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import CloseIcon from '@mui/icons-material/Close';
import GridViewIcon from '@mui/icons-material/GridView';
import RefreshIcon from '@mui/icons-material/Refresh';
import TuneIcon from '@mui/icons-material/Tune';
import ViewListIcon from '@mui/icons-material/ViewList';
import type { DirEntry } from '../../../shared/ipc-types';
import type { RootState } from '-/reducers';
import { flushCollectionProfile } from '-/services/collection-save-flush';
import {
  isCollectionBound, selectCollectionRecovery, setCollectionDisplay, setCollectionRecovery, type SmartCollection,
} from '-/reducers/savedsearches';
import AdvancedSearchDialog from '../AdvancedSearchDialog';
import CollectionResults from './CollectionResults';
import CollectionTagFeedback from './CollectionTagFeedback';
import { useCollectionPage } from './useCollectionPage';
import { useCollectionTags } from './useCollectionTags';

interface Props {
  collection: SmartCollection;
  locationName: string;
  readOnly: boolean;
  onClose: () => void;
  onLocate: (entry: DirEntry) => void;
}

export default function CollectionDialog({ collection, locationName, readOnly, onClose, onLocate }: Props) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const [filters, setFilters] = useState(false);
  const { page, phase, error, refresh, loadMore, reloadLoaded } = useCollectionPage(collection, readOnly);
  const { id, viewMode, sort, rootPath } = collection;
  const recovery = useSelector((state: RootState) => selectCollectionRecovery(state, collection));
  const tags = useCollectionTags({
    rootPath, readOnly, entries: page?.entries, reloadLoaded, recovery,
    saveRecovery: (batch) => {
      // Unregistering a location retains the pinned query, but a late IPC
      // receipt must not recreate the old location's recovery record.
      if (store.getState().locations.items.some((location) => isCollectionBound(collection, location))) {
        dispatch(setCollectionRecovery(collection, batch));
        return flushCollectionProfile();
      }
      return undefined;
    },
  });
  const ascending = sort.dir === 'asc';
  const direction = t(ascending ? 'kgRelSortAscending' : 'kgRelSortDescending');
  const busy = phase === 'loading' || tags.busy;
  const count = page?.entries.length ?? 0;
  const message = phase === 'missing' ? t('collectionIndexMissing')
    : phase === 'unavailable' ? t('collectionUnavailable')
    : phase === 'changed' ? t('searchIndexChanged')
    : phase === 'failed' ? t('searchFailed', { message: error })
    : null;
  return (
    <Dialog
      open onClose={tags.busy ? undefined : onClose} fullWidth maxWidth="lg" data-testid="collection-dialog"
      slotProps={{ paper: { sx: {
        height: 'min(84vh, 820px)', width: 'calc(100% - 32px)', maxHeight: 'calc(100% - 32px)', m: 2,
      } } }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, pt: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <DialogTitle noWrap title={collection.name} sx={{ p: 0 }}>{collection.name}</DialogTitle>
          <Typography noWrap variant="body2" color="text.secondary" title={rootPath}>{locationName}</Typography>
        </Box>
        {tags.checking
          ? <CircularProgress size={16} aria-label={t('loading')} />
          : !tags.writable && <Chip size="small" label={t('readOnly')} />}
        <IconButton aria-label={t('close')} disabled={tags.busy} onClick={onClose}><CloseIcon /></IconButton>
      </Box>
      <Box sx={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, px: 2, py: 1,
        borderBottom: 1, borderColor: 'divider',
      }}>
        <ToggleButtonGroup
          size="small" exclusive value={viewMode} disabled={tags.busy}
          onChange={(_, mode: SmartCollection['viewMode'] | null) => {
            if (mode) dispatch(setCollectionDisplay(id, { viewMode: mode }));
          }}
        >
          <ToggleButton value="list" title={t('viewList')} aria-label={t('viewList')}>
            <ViewListIcon fontSize="small" />
          </ToggleButton>
          <ToggleButton value="gallery" title={t('viewGallery')} aria-label={t('viewGallery')}>
            <GridViewIcon fontSize="small" />
          </ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Typography variant="body2" color="text.secondary" sx={{ display: { xs: 'none', sm: 'block' } }}>
            {t('collectionSortAll')}
          </Typography>
          <Select
            size="small" value={sort.key} disabled={tags.busy} inputProps={{ 'aria-label': t('collectionSortAll') }}
            onChange={(event) => dispatch(setCollectionDisplay(id, {
              sort: { key: event.target.value as typeof sort.key, dir: sort.dir },
            }))}
          >
            {(['name', 'extension', 'size', 'modified'] as const).map((key) => (
              <MenuItem key={key} value={key}>{t(key)}</MenuItem>
            ))}
          </Select>
          <Tooltip title={direction}>
            <IconButton
              size="small" aria-label={direction} data-testid="collection-direction" disabled={tags.busy}
              onClick={() => dispatch(setCollectionDisplay(id, { sort: {
                key: sort.key, dir: ascending ? 'desc' : 'asc',
              } }))}
            >
              {ascending ? <ArrowUpwardIcon /> : <ArrowDownwardIcon />}
            </IconButton>
          </Tooltip>
        </Box>
        <Button
          size="small" startIcon={<TuneIcon />} sx={{ ml: 'auto', textTransform: 'none' }}
          disabled={!page || tags.busy} onClick={() => setFilters(true)}
        >
          {t('collectionFilters')}
        </Button>
        <IconButton
          size="small" aria-label={t('refreshResults')} disabled={busy}
          onClick={tags.needsSync && tags.writable ? tags.sync : refresh}
        >
          <RefreshIcon />
        </IconButton>
      </Box>
      {busy && <LinearProgress />}
      {tags.report && (
        <CollectionTagFeedback
          report={tags.report} restored={tags.restored} change={tags.report} busy={busy} onRetry={tags.retry}
          onRefresh={tags.writable ? tags.sync : undefined} onDismiss={tags.dismiss}
          legacyPaths={tags.legacyPaths} onReadLegacy={tags.readLegacy}
          onConfirmLegacy={tags.confirmLegacy} onForgetLegacy={tags.forgetLegacy}
        />
      )}
      {message && (
        <Alert
          severity={phase === 'failed' ? 'error' : 'warning'}
          action={
            <Button size="small" color="inherit" disabled={busy} onClick={page?.nextCursor ? loadMore : refresh}>
              {t(phase === 'changed' ? 'refreshResults' : 'retry')}
            </Button>
          }
        >
          {message}
        </Alert>
      )}
      {page && count > 0 ? (
        <CollectionResults
          rootPath={rootPath} entries={page.entries} viewMode={viewMode} onLocate={onLocate}
          writing={tags.busy} editDisabled={busy || !tags.canApply}
          onEdit={tags.writable ? tags.apply : undefined}
        />
      ) : (
        <Box sx={{ flex: 1, display: 'grid', placeItems: 'center', color: 'text.secondary' }} role="status">
          {busy ? t('searching') : phase === 'ready' ? t('noResults') : null}
        </Box>
      )}
      {page && count > 0 && (
        <Box sx={{
          display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1,
          borderTop: 1, borderColor: 'divider',
        }}>
          <Typography role="status" variant="body2" color="text.secondary" sx={{ flex: 1 }}>
            {t(page.hasMore ? 'collectionLoaded' : 'resultsCount', { count })}
          </Typography>
          {page.nextCursor && phase !== 'failed' && (
            <Button size="small" disabled={busy} onClick={loadMore}>{t(busy ? 'searching' : 'loadMore')}</Button>
          )}
        </Box>
      )}
      {filters && (
        <AdvancedSearchDialog open collection={collection} onClose={() => setFilters(false)} onNavigate={onClose} />
      )}
    </Dialog>
  );
}
