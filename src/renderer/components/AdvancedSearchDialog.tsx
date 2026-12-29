import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector } from 'react-redux';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';

import AdvancedSearchResults from './AdvancedSearchResults';
import type { AdvancedSearchPage, IndexEntry } from '../../shared/ipc-types';
import { ymdLocal } from '../../shared/date-utils';
import { RootState } from '-/reducers';
import { EMPTY_ARR, EMPTY_OBJ } from '-/constants';
import {
  addSavedSearch,
  addSmartCollection,
  isCollectionBound,
  isPinnableQuery,
  removeSavedSearch,
  type SmartCollection,
} from '-/reducers/savedsearches';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useShowFileBrowser } from '-/hooks/ExtensionContextProvider';
import { DirectoryUIContext } from '-/hooks/DirectoryContentContextProvider';
import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import { joinPath, parentDir } from '-/services/path-util';
import {
  isQueryEmpty,
  parseExtensions,
  type SearchQuery,
  type TagMatch,
  type TypeFilter,
} from '-/services/search-filter';
import PromptDialog from '-/components/PromptDialog';

interface AdvancedSearchDialogProps {
  open: boolean;
  onClose: () => void;
  collection?: SmartCollection;
  onNavigate?: () => void;
}

interface SearchState {
  query: SearchQuery;
  results: AdvancedSearchPage | null;
  busy: boolean;
  error: string | null;
}

const EMPTY_PAGE: AdvancedSearchPage = {
  entries: [],
  hasMore: false,
  nextCursor: null,
  indexChanged: false,
};

const MB = 1024 * 1024;

/** Parses a number field; blank or invalid → null. */
function numOrNull(raw: string): number | null {
  const n = parseFloat(raw);
  return raw.trim() === '' || Number.isNaN(n) ? null : n;
}

/** Formats epoch-ms as a local `YYYY-MM-DD` for a date input (blank if null). */
function msToDateInput(ms: number | null): string {
  return ms === null ? '' : ymdLocal(new Date(ms));
}

/**
 * Advanced search over the active location's SQLite index. Assembles a
 * structured {@link SearchQuery} from the form and runs it as SQL in main
 * (index-db.ts advancedQueryPage). Clicking a result navigates to it.
 */
export default function AdvancedSearchDialog({
  open,
  onClose,
  collection,
  onNavigate,
}: AdvancedSearchDialogProps) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const { currentLocation, navigateTo } = useCurrentLocationContext();
  const showFileBrowser = useShowFileBrowser();
  const directory = useContext(DirectoryUIContext);
  const collectionsEnabled = useSelector(
    (s: RootState) => s.settings?.smartCollectionsEnabled !== false
  );
  const visible = open && (!collection ||
    (collectionsEnabled && isCollectionBound(collection, currentLocation)));
  const savedSearches = useSelector(
    (s: RootState) => s.savedsearches?.items ?? EMPTY_ARR
  );
  const tagColors = useSelector(
    (s: RootState) => s.settings?.tagColors ?? EMPTY_OBJ
  );
  const tagGroups = useSelector(
    (s: RootState) => s.taglibrary?.groups ?? EMPTY_ARR
  );

  // Tag suggestions: the index's distinct tags (async, from main) merged with
  // tag-group tags and any colored tag, so the picker is useful even before the
  // index is built.
  const [indexTags, setIndexTags] = useState<string[]>([]);
  useEffect(() => {
    if (!currentLocation || !visible) {
      setIndexTags([]);
      return;
    }
    let cancelled = false;
    ipcApi
      .indexTags(currentLocation.path)
      .then((tags) => {
        if (!cancelled) setIndexTags(tags);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, currentLocation?.id, currentLocation?.path]);

  const allTags = useMemo(() => {
    const set = new Set<string>(indexTags);
    for (const g of tagGroups) for (const tg of g.tags) set.add(tg);
    for (const tag of Object.keys(tagColors)) set.add(tag);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [indexTags, tagGroups, tagColors]);

  // Form state (assembled into a SearchQuery on submit).
  const [text, setText] = useState('');
  const [type, setType] = useState<TypeFilter>('any');
  const [tags, setTags] = useState<string[]>([]);
  const [tagMatch, setTagMatch] = useState<TagMatch>('all');
  const [excludeTags, setExcludeTags] = useState<string[]>([]);
  const [extRaw, setExtRaw] = useState('');
  const [sizeMin, setSizeMin] = useState('');
  const [sizeMax, setSizeMax] = useState('');
  const [after, setAfter] = useState('');
  const [before, setBefore] = useState('');

  // Keep the exact submitted filters with their cursor. Rebuilding a saved
  // search from the form could lose precision (e.g. date-only inputs).
  const [search, setSearch] = useState<SearchState | null>(null);
  const results = search?.results;
  const busy = search?.busy ?? false;
  const activeRequest = useRef<SearchState | null>(null);
  const [saveMode, setSaveMode] = useState<'search' | 'collection' | null>(null);

  const clearResults = useCallback(() => {
    activeRequest.current = null;
    setSearch(null);
  }, []);

  function changeFilter<T>(setFilter: (value: T) => void, value: T) {
    clearResults();
    setFilter(value);
  }

  const buildQuery = (): SearchQuery => {
    // Extension / size constraints only make sense for files. When searching
    // folders, ignore them (the fields are also disabled in the UI).
    const fileOnly = type !== 'folders';
    const min = numOrNull(sizeMin);
    const max = numOrNull(sizeMax);
    const afterMs = after ? new Date(`${after}T00:00:00`).getTime() : NaN;
    const beforeMs = before ? new Date(`${before}T23:59:59.999`).getTime() : NaN;
    return {
      text,
      tags,
      tagMatch,
      excludeTags,
      type,
      extensions: fileOnly ? parseExtensions(extRaw) : [],
      sizeMinBytes: fileOnly && min !== null ? Math.round(min * MB) : null,
      sizeMaxBytes: fileOnly && max !== null ? Math.round(max * MB) : null,
      modifiedAfter: Number.isNaN(afterMs) ? null : afterMs,
      modifiedBefore: Number.isNaN(beforeMs) ? null : beforeMs,
    };
  };

  const runQuery = useCallback(async (
    query: SearchQuery,
    previous: AdvancedSearchPage | null = null
  ) => {
    // Guard even clicks arriving before React has disabled the button.
    if (activeRequest.current) return;
    const request = { query, results: previous, busy: true, error: null };
    activeRequest.current = request;
    setSearch(request);
    try {
      const page = currentLocation
        ? await ipcApi.advancedIndexPage(
            currentLocation.path,
            query,
            previous?.nextCursor ?? undefined,
            collection?.sort
          )
        : EMPTY_PAGE;
      if (activeRequest.current !== request) return;
      // A changed index invalidates every previously loaded hit and cursor.
      const merged = page.indexChanged
        ? { ...EMPTY_PAGE, indexChanged: true }
        : previous
          ? { ...page, entries: previous.entries.concat(page.entries) }
          : page;
      setSearch({ ...request, results: merged, busy: false });
    } catch (e) {
      if (activeRequest.current !== request) {
        console.warn('[advanced-search] superseded query failed', e);
        return;
      }
      // Retain the previous page for retry only when appending to this query.
      setSearch({
        ...request,
        busy: false,
        error: t('searchFailed', { message: errorMessage(e) }),
      });
    } finally {
      if (activeRequest.current === request) activeRequest.current = null;
    }
  }, [currentLocation, collection?.sort, t]);

  /** Loads a saved query into the form fields and runs it immediately. */
  const applyQuery = useCallback((q: SearchQuery) => {
    clearResults();
    setText(q.text);
    setType(q.type);
    setTags(q.tags);
    setTagMatch(q.tagMatch);
    setExcludeTags(q.excludeTags);
    setExtRaw(q.extensions.join(', '));
    setSizeMin(q.sizeMinBytes !== null ? String(q.sizeMinBytes / MB) : '');
    setSizeMax(q.sizeMaxBytes !== null ? String(q.sizeMaxBytes / MB) : '');
    setAfter(msToDateInput(q.modifiedAfter));
    setBefore(msToDateInput(q.modifiedBefore));
    void runQuery(q);
  }, [clearResults, runQuery]);

  // A saved query can carry sub-day timestamps. Keep them intact until the
  // user actually changes a filter, which clears the submitted query above.
  const currentQuery = search?.query ?? buildQuery();
  const empty = isQueryEmpty(currentQuery);
  const canPin = collectionsEnabled && !!currentLocation && isPinnableQuery(currentQuery);
  const pinning = saveMode === 'collection';

  const handleSaveConfirm = (name: string) => {
    setSaveMode(null);
    if (!visible || empty) return;
    if (saveMode === 'search') {
      dispatch(addSavedSearch(name, currentQuery));
    } else if (pinning && canPin && currentLocation) {
      dispatch(addSmartCollection({
        name,
        query: currentQuery,
        locationId: currentLocation.id,
        rootPath: currentLocation.path,
        viewMode: collection?.viewMode ?? (directory?.viewMode === 'gallery' ? 'gallery' : 'list'),
        sort: collection?.sort ?? directory?.sort ?? { key: 'name', dir: 'asc' },
      }));
      notifyApp(t('smartCollectionPinned', { name }), 'info');
    }
  };

  const handleSearch = () => {
    void runQuery(currentQuery);
  };

  const handleReset = useCallback(() => {
    setText('');
    setType('any');
    setTags([]);
    setTagMatch('all');
    setExcludeTags([]);
    setExtRaw('');
    setSizeMin('');
    setSizeMax('');
    setAfter('');
    setBefore('');
    clearResults();
  }, [clearResults]);

  // React can replay effects in StrictMode. Run a preview only when its
  // session changes, never when the directory rerenders or the user edits
  // the form. Discard a pending prompt and late hits on root changes.
  const session = useRef<{
    visible: boolean;
    locationId?: string;
    path?: string;
    collectionId?: string;
  }>();
  useLayoutEffect(() => {
    const previous = session.current;
    const locationId = currentLocation?.id;
    const path = currentLocation?.path;
    const collectionId = collection?.id;
    if (previous?.visible === visible && previous.locationId === locationId &&
        previous.path === path && previous.collectionId === collectionId) return;
    session.current = { visible, locationId, path, collectionId };
    setSaveMode(null);
    if (visible && collection) applyQuery(collection.query);
    else if (previous?.collectionId) handleReset();
    else clearResults();
  }, [visible, currentLocation?.id, currentLocation?.path, collection, applyQuery, handleReset, clearResults]);

  const handlePick = (entry: IndexEntry) => {
    if (!currentLocation) return;
    const abs = joinPath(currentLocation.path, entry.path);
    showFileBrowser();
    if (entry.isDir) navigateTo(abs);
    else navigateTo(parentDir(abs), abs);
    onNavigate?.();
    onClose();
  };

  const hits = currentLocation && results && results.entries.length > 0 ? (
    <AdvancedSearchResults
      rootPath={currentLocation.path}
      entries={results.entries}
      onPick={handlePick}
    />
  ) : null;

  return (
    <Dialog open={visible} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ position: 'relative' }}>
        {t('advancedSearch')}
        {/* Indeterminate progress on the title's bottom edge: a search over a
            large index takes a moment and used to look like a dead button. */}
        {busy ? (
          <LinearProgress
            aria-label={t('searching')}
            sx={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}
          />
        ) : null}
      </DialogTitle>
      {collection && currentLocation && search?.query === collection.query && (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="smart-collection-preview"
          title={currentLocation.path}
          noWrap
          sx={{ px: 3, pb: 1, flexShrink: 0 }}
        >
          {t('smartCollectionPreview', { name: collection.name, location: currentLocation.name })}
        </Typography>
      )}
      {search && results && (
        <Stack
          direction="row"
          sx={{ px: 3, pb: 1.5, gap: 1, alignItems: 'center' }}
        >
          <Typography
            role="status"
            data-testid="advanced-search-summary"
            variant="body2"
            sx={{ flex: 1 }}
          >
            {results.indexChanged
              ? t('searchIndexChanged')
              : results.hasMore
                ? t('resultsTruncated', { shown: results.entries.length })
                : t('resultsCount', { count: results.entries.length })}
          </Typography>
          {results.indexChanged ? (
            <Button
              size="small"
              variant="outlined"
              onClick={() => void runQuery(search.query)}
            >
              {t('refreshResults')}
            </Button>
          ) : results.nextCursor && !search.error ? (
            <Button
              size="small"
              variant="outlined"
              disabled={busy}
              onClick={() => void runQuery(search.query, results)}
            >
              {t('loadMore')}
            </Button>
          ) : null}
        </Stack>
      )}
      {search?.error && (
        <Alert
          severity="error"
          sx={{ overflowWrap: 'anywhere' }}
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => void runQuery(search.query, search.results)}
            >
              {t('retry')}
            </Button>
          }
        >
          {search.error}
        </Alert>
      )}
      <DialogContent dividers aria-busy={busy}>
        <Stack sx={{ gap: 2, pt: 0.5 }}>
          {collection && hits}
          {savedSearches.length > 0 ? (
            <Box>
              <Typography
                variant="overline"
                color="text.secondary"
                sx={{ display: 'block' }}
              >
                {t('savedSearches')}
              </Typography>
              <Stack
                direction="row"
                sx={{ flexWrap: 'wrap', gap: 0.75, mt: 0.5 }}
              >
                {savedSearches.map((s) => (
                  <Chip
                    key={s.id}
                    label={s.name}
                    size="small"
                    variant="outlined"
                    onClick={() => applyQuery(s.query)}
                    onDelete={() => dispatch(removeSavedSearch(s.id))}
                  />
                ))}
              </Stack>
            </Box>
          ) : null}

          <TextField
            size="small"
            label={t('filenameContains')}
            value={text}
            onChange={(e) => changeFilter(setText, e.target.value)}
            autoFocus={!collection}
            fullWidth
          />

          <Box>
            <Typography
              variant="overline"
              color="text.secondary"
              sx={{ display: 'block' }}
            >
              {t('fileType')}
            </Typography>
            <ToggleButtonGroup
              size="small"
              exclusive
              value={type}
              onChange={(_, v: TypeFilter | null) => v && changeFilter(setType, v)}
              sx={{ display: 'flex', mt: 0.5 }}
            >
              <ToggleButton value="any" sx={{ flex: 1 }}>
                {t('typeAny')}
              </ToggleButton>
              <ToggleButton value="files" sx={{ flex: 1 }}>
                {t('typeFiles')}
              </ToggleButton>
              <ToggleButton value="folders" sx={{ flex: 1 }}>
                {t('typeFolders')}
              </ToggleButton>
            </ToggleButtonGroup>
          </Box>

          <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-start' }}>
            <Autocomplete
              multiple
              freeSolo
              size="small"
              options={allTags}
              value={tags}
              onChange={(_, v) => changeFilter(setTags, v)}
              sx={{ flex: 1 }}
              renderInput={(params) => (
                <TextField {...params} label={t('includeTags')} />
              )}
            />
            <ToggleButtonGroup
              size="small"
              exclusive
              value={tagMatch}
              onChange={(_, v: TagMatch | null) => v && changeFilter(setTagMatch, v)}
              sx={{ mt: 0.25 }}
            >
              <ToggleButton value="all">{t('matchAll')}</ToggleButton>
              <ToggleButton value="any">{t('matchAny')}</ToggleButton>
            </ToggleButtonGroup>
          </Stack>

          <Autocomplete
            multiple
            freeSolo
            size="small"
            options={allTags}
            value={excludeTags}
            onChange={(_, v) => changeFilter(setExcludeTags, v)}
            renderInput={(params) => (
              <TextField {...params} label={t('excludeTags')} />
            )}
          />

          <TextField
            size="small"
            label={t('extensions')}
            placeholder={t('extensionsPlaceholder')}
            value={extRaw}
            onChange={(e) => changeFilter(setExtRaw, e.target.value)}
            fullWidth
            disabled={type === 'folders'}
            helperText={type === 'folders' ? t('filesOnlyFilter') : undefined}
          />

          <Stack direction="row" sx={{ gap: 1 }}>
            <TextField
              size="small"
              type="number"
              label={t('minSizeMb')}
              value={sizeMin}
              onChange={(e) => changeFilter(setSizeMin, e.target.value)}
              fullWidth
              disabled={type === 'folders'}
            />
            <TextField
              size="small"
              type="number"
              label={t('maxSizeMb')}
              value={sizeMax}
              onChange={(e) => changeFilter(setSizeMax, e.target.value)}
              fullWidth
              disabled={type === 'folders'}
            />
          </Stack>

          <Stack direction="row" sx={{ gap: 1 }}>
            <TextField
              size="small"
              type="date"
              label={t('modifiedAfter')}
              value={after}
              onChange={(e) => changeFilter(setAfter, e.target.value)}
              fullWidth
              slotProps={{ inputLabel: { shrink: true } }}
            />
            <TextField
              size="small"
              type="date"
              label={t('modifiedBefore')}
              value={before}
              onChange={(e) => changeFilter(setBefore, e.target.value)}
              fullWidth
              slotProps={{ inputLabel: { shrink: true } }}
            />
          </Stack>

          {!collection && hits}
        </Stack>
      </DialogContent>
      <DialogActions disableSpacing sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button onClick={handleReset} color="inherit">
          {t('reset')}
        </Button>
        <Button
          onClick={() => setSaveMode('search')}
          color="inherit"
          disabled={empty}
        >
          {t('saveSearch')}
        </Button>
        {collectionsEnabled && (
          <Button
            onClick={() => setSaveMode('collection')}
            disabled={!canPin}
          >
            {t('pinSmartCollection')}
          </Button>
        )}
        <Box sx={{ flex: 1 }} />
        <Button onClick={onClose} variant="outlined">
          {t('close')}
        </Button>
        <Button onClick={handleSearch} variant="contained" disabled={busy}>
          {busy ? t('searching') : t('search')}
        </Button>
      </DialogActions>

      <PromptDialog
        open={visible && saveMode !== null}
        title={t(pinning ? 'pinSmartCollection' : 'saveSearch')}
        label={t(pinning ? 'smartCollectionName' : 'searchName')}
        onConfirm={handleSaveConfirm}
        onClose={() => setSaveMode(null)}
      />
    </Dialog>
  );
}
