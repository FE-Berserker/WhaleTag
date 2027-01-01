import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector } from 'react-redux';
import { markMilestone } from '-/reducers/settings/system';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  List,
  Popover,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import TuneIcon from '@mui/icons-material/Tune';
import ManageSearchIcon from '@mui/icons-material/ManageSearch';

import SearchResultButton from './SearchResultButton';
import ErrorBoundary from './ErrorBoundary';
import type { IndexEntry, FulltextHit } from '../../shared/ipc-types';
import { RootState } from '-/reducers';
import { useLocationIndexContext } from '-/hooks/LocationIndexContextProvider';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useShowFileBrowser } from '-/hooks/ExtensionContextProvider';
import { ipcApi } from '-/services/ipc-api';
import { basename, isSameOrDescendant, joinPath, parentDir } from '-/services/path-util';
import { searchAllFulltext } from '-/services/fulltext-search';
import { errorMessage } from '-/services/errors';
import { isImeComposing } from './ime-guard';

function loadAdvancedSearchDialog() {
  return import('-/components/AdvancedSearchDialog');
}

/** True if `s` contains any CJK ideograph / symbol / fullwidth character. */
function hasCjk(s: string): boolean {
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
      (code >= 0x3400 && code <= 0x4dbf) || // CJK Extension A
      (code >= 0x3000 && code <= 0x303f) || // CJK symbols & punctuation
      (code >= 0xff00 && code <= 0xffef) // Fullwidth forms
    ) {
      return true;
    }
  }
  return false;
}

/** Highlight style shared by filename matches and content-snippet matches. */
function Mark({ children }: { children: ReactNode }): ReactNode {
  return (
    <Box
      component="mark"
      sx={{
        bgcolor: 'warning.main',
        color: '#1f2937',
        borderRadius: 0.5,
        px: '2px',
      }}
    >
      {children}
    </Box>
  );
}

/**
 * Wraps every case-insensitive occurrence of `query` in `text` with <mark>.
 * Computed client-side from the hit name + the query (SQLite FTS5 returns hits
 * but not byte ranges, so we no longer rely on Fuse's match indices).
 */
function Highlighted({
  text,
  query,
}: {
  text: string;
  query: string;
}): ReactNode {
  const needle = query.trim().toLowerCase();
  if (!needle) return text;
  const lower = text.toLowerCase();
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  let idx = lower.indexOf(needle, cursor);
  while (idx !== -1) {
    if (idx > cursor) nodes.push(text.slice(cursor, idx));
    nodes.push(<Mark key={i}>{text.slice(idx, idx + needle.length)}</Mark>);
    i += 1;
    cursor = idx + needle.length;
    idx = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

const SNIPPET_MARK_SPLIT = /(<\/?mark>)/g;

/**
 * A content snippet is plain text in which the matched words are wrapped in
 * literal `<mark>…</mark>` (FTS5 `snippet()` markup, and the same markup for
 * the CJK substring fallback). The markers become highlights here; the rest is
 * rendered as React text nodes, never as HTML.
 */
function SnippetWithMarks({ snippet }: { snippet: string }): ReactNode {
  if (!snippet.includes('<mark>')) return snippet;
  const nodes: ReactNode[] = [];
  let inMark = false;
  snippet.split(SNIPPET_MARK_SPLIT).forEach((part, i) => {
    if (part === '<mark>') inMark = true;
    else if (part === '</mark>') inMark = false;
    else if (part) nodes.push(inMark ? <Mark key={i}>{part}</Mark> : part);
  });
  return <>{nodes}</>;
}

/**
 * Cross-location filename search. Search runs ONLY on Enter (editing/deleting
 * the query never triggers a search); Escape clears. Results show matched
 * substrings highlighted; clicking a result navigates to its directory.
 */
const EMPTY_FULLTEXT_PATHS: string[] = [];

export default function SearchBar() {
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const showFileBrowser = useShowFileBrowser();
  const { status, progress, build, search } = useLocationIndexContext();
  const { currentLocation, navigateTo, navigateToInLocation } =
    useCurrentLocationContext();
  const fulltextPaths = useSelector(
    (s: RootState) => s.settings?.fulltextPaths ?? EMPTY_FULLTEXT_PATHS
  );
  const locations = useSelector((s: RootState) => s.locations.items);
  // Full-text results can come from roots outside the active location.
  // The first matching root wins, as in searchAllFulltext's merge order.
  const contentSources = useMemo(() => {
    const roots = fulltextPaths.map((path) => ({
      path,
      label: locations.find((location) => location.path === path)?.name || basename(path) || path,
    }));
    const labels = new Set<string>();
    const duplicates = new Set<string>();
    for (const { label } of roots) {
      if (labels.has(label)) duplicates.add(label);
      labels.add(label);
    }
    return roots.map(({ path, label }) => ({
      path,
      label: duplicates.has(label) ? path : label,
    }));
  }, [fulltextPaths, locations]);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<IndexEntry[]>([]);
  const [contentResults, setContentResults] = useState<FulltextHit[]>([]);
  // Roots whose full-text search failed: results from the healthy roots are
  // still useful, but the user must know the result set is incomplete.
  const [contentFailedRoots, setContentFailedRoots] = useState<string[]>([]);
  const [contentMode, setContentMode] = useState(false);
  const [contentBusy, setContentBusy] = useState(false);
  // A failed search must not look like "no results" (or, worse, leave the
  // previous query's hits on screen as if they answered this query).
  const [searchError, setSearchError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedEverOpened, setAdvancedEverOpened] = useState(false);
  const [advancedAttempt, setAdvancedAttempt] = useState(0);
  const [advancedFailed, setAdvancedFailed] = useState(false);
  // React.lazy memoizes a rejected import. Recreate it only for an explicit
  // retry; ordinary close/reopen keeps the dialog's mounted state intact.
  const AdvancedSearchDialog = useMemo(
    () => lazy(loadAdvancedSearchDialog),
    // The attempt counter intentionally recreates a rejected React.lazy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [advancedAttempt]
  );
  const anchorRef = useRef<HTMLDivElement>(null);

  const retryAdvanced = () => {
    setAdvancedFailed(false);
    setAdvancedAttempt((attempt) => attempt + 1);
    setAdvancedEverOpened(true);
    setAdvancedOpen(true);
  };

  const busy = status === 'loading' || status === 'building';
  const fulltextOn = fulltextPaths.length > 0;

  // docs/04 §10: live build progress next to the spinner, e.g. "Indexing…
  // 1,234" (scan, no total) or "Indexing… 1,234/5,000" (ingest).
  const progressText =
    status === 'building' && progress
      ? progress.total != null
        ? t('indexBuildingTotal', {
            processed: progress.processed,
            total: progress.total,
          })
        : t('indexBuilding', { processed: progress.processed })
      : null;

  // Enter can fire again while a slower query is still in flight, and the
  // content/index mode can switch mid-flight. Only the newest query may
  // publish results — otherwise a slow first search overwrites a newer one.
  const searchSeqRef = useRef(0);
  // Editing does not submit a new query. Explicitly retire the old one, even
  // when the next input is identical (clear, then type the same text again).
  const dismissSearch = useCallback(() => {
    searchSeqRef.current += 1;
    setOpen(false);
    setContentBusy(false);
    setSearchError(null);
  }, []);

  useLayoutEffect(() => {
    dismissSearch();
    if (!fulltextOn) setContentMode(false);
  }, [currentLocation?.id, currentLocation?.path, fulltextPaths, fulltextOn, dismissSearch]);

  /** Run the search (Enter only). No-op if not ready or query too short. */
  const runSearch = async () => {
    const seq = ++searchSeqRef.current;
    const isCurrent = () => seq === searchSeqRef.current;
    const q = query.trim();
    if (contentMode) {
      // Full-text content search across enabled roots (runs in main process).
      if (!q) {
        // Clearing the box and pressing Enter bumps the seq above, so the
        // in-flight query's `finally` skips on `isCurrent()` — release the
        // spinner here or it stays on forever.
        setContentBusy(false);
        setContentResults([]);
        setContentFailedRoots([]);
        setSearchError(null);
        setOpen(false);
        return;
      }
      setContentBusy(true);
      setSearchError(null);
      try {
        const { hits, failedRoots } = await searchAllFulltext(fulltextPaths, q);
        if (!isCurrent()) return;
        setContentResults(hits);
        setContentFailedRoots(failedRoots);
      } catch (e) {
        if (!isCurrent()) return;
        // Clear the previous hits: keeping them would present stale data as
        // this query's result while the failure stayed invisible.
        setContentResults([]);
        setContentFailedRoots([]);
        setSearchError(t('searchFailed', { message: errorMessage(e) }));
      } finally {
        if (isCurrent()) {
          setContentBusy(false);
          setOpen(true);
        }
      }
      return;
    }
    // CJK single-character queries are allowed; Latin/ASCII need >= 2 chars
    // (a single ASCII letter would match far too many files).
    if (status !== 'ready' || !q || (q.length < 2 && !hasCjk(q))) {
      // Same cancellation rule as the content branch: a superseded content
      // search must not leave its spinner armed after a mode switch.
      setContentBusy(false);
      setResults([]);
      setSearchError(null);
      setOpen(false);
      return;
    }
    setSearchError(null);
    try {
      const hits = await search(query);
      if (!isCurrent()) return;
      setResults(hits);
    } catch (e) {
      if (!isCurrent()) return;
      setResults([]);
      setSearchError(t('searchFailed', { message: errorMessage(e) }));
    }
    if (isCurrent()) setOpen(true);
  };

  const handlePick = (entry: IndexEntry) => {
    if (!currentLocation) return;
    const abs = joinPath(currentLocation.path, entry.path);
    showFileBrowser();
    if (entry.isDir) navigateTo(abs);
    else navigateTo(parentDir(abs), abs);
    dismissSearch();
    setQuery('');
  };

  /** Navigate to a content hit — into its location if known, else open natively. */
  const handlePickContent = async (hit: FulltextHit) => {
    const seq = searchSeqRef.current;
    try {
      const loc = locations.find((l) => isSameOrDescendant(l.path, hit.path));
      if (loc) {
        showFileBrowser();
        navigateToInLocation(loc.id, parentDir(hit.path), hit.path);
      } else {
        if (await ipcApi.openNative(hit.path) === 'opened') dispatch(markMilestone('open-file'));
      }
      if (seq !== searchSeqRef.current) return;
      dismissSearch();
      setQuery('');
    } catch (e) {
      if (seq !== searchSeqRef.current) return;
      setSearchError(t('searchFailed', { message: errorMessage(e) }));
      setOpen(true);
    }
  };

  const clear = () => {
    dismissSearch();
    setQuery('');
    setResults([]);
    setContentResults([]);
    setContentFailedRoots([]);
  };

  // No index yet: offer to build one.
  if (status === 'idle') {
    return (
      <Button
        data-coach-target="search-bar"
        size="small"
        variant="outlined"
        startIcon={<SearchIcon />}
        onClick={build}
        disabled={!currentLocation}
      >
        {t('buildIndex')}
      </Button>
    );
  }

  // Index errored: let the user retry.
  if (status === 'error') {
    return (
      <Tooltip title={t('indexError')}>
        <span data-coach-target="search-bar">
          <Button
            size="small"
            startIcon={<SearchIcon />}
            onClick={build}
            disabled={busy}
          >
            {t('rebuildIndex')}
          </Button>
        </span>
      </Tooltip>
    );
  }

  return (
    <Box
      data-coach-target="search-bar"
      sx={{
        display: 'flex',
        position: 'relative',
        alignItems: 'center',
        gap: 0.5,
        flex: '0 0 220px',
        minWidth: 0,
        maxWidth: 220,
      }}
    >
      <Box ref={anchorRef} sx={{ flex: 1, minWidth: 0 }}>
        <TextField
          size="small"
          placeholder={contentMode ? t('searchContents') : t('search')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            dismissSearch();
          }}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void runSearch();
            } else if (e.key === 'Escape') {
              clear();
            }
          }}
          sx={{
            width: '100%',
            '& .MuiInputBase-root': { height: 30, borderRadius: '6px' },
          }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  {busy || contentBusy ? (
                    <CircularProgress size={16} />
                  ) : (
                    <SearchIcon fontSize="small" />
                  )}
                </InputAdornment>
              ),
              endAdornment: query ? (
                <InputAdornment position="end">
                  <Tooltip title={t('clear')}>
                    <IconButton
                      size="small"
                      aria-label={t('clear')}
                      onClick={clear}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              ) : null,
            },
            htmlInput: {
              'aria-label': contentMode ? t('searchContents') : t('search'),
            },
          }}
        />
        <Popover
          open={open}
          anchorEl={anchorRef.current}
          onClose={dismissSearch}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          slotProps={{ paper: { sx: { width: 380, maxWidth: 'calc(100vw - 32px)' } } }}
        >
          {searchError ? (
            <Alert
              severity="error"
              sx={{ m: 1 }}
              action={
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => void runSearch()}
                >
                  {t('retry')}
                </Button>
              }
            >
              {searchError}
            </Alert>
          ) : null}
          {searchError ? null : contentMode ? (
            <>
              {contentFailedRoots.length > 0 ? (
                <Alert severity="warning" sx={{ m: 1 }}>
                  {t('searchPartialFailure', {
                    count: contentFailedRoots.length,
                  })}
                </Alert>
              ) : null}
              {contentResults.length === 0 ? (
                <Typography
                  variant="body2"
                  sx={{ p: 2 }}
                  color="text.secondary"
                >
                  {t('fulltextNoResults')}
                </Typography>
              ) : (
                <List dense sx={{ maxHeight: 360, overflow: 'auto' }}>
                  {contentResults.map((hit) => {
                    const source = contentSources.find((root) => isSameOrDescendant(root.path, hit.path));
                    return (
                      <SearchResultButton
                        key={hit.path}
                        rootPath={source?.path ?? ''}
                        rootLabel={source?.label}
                        path={hit.path}
                        name={hit.name}
                        snippet={<SnippetWithMarks snippet={hit.snippet} />}
                        onPick={() => void handlePickContent(hit)}
                      />
                    );
                  })}
                </List>
              )}
            </>
          ) : results.length === 0 ? (
            <Typography variant="body2" sx={{ p: 2 }} color="text.secondary">
              {t('noResults')}
            </Typography>
          ) : (
            <List dense sx={{ maxHeight: 360, overflow: 'auto' }}>
              {results.map((entry) => (
                <SearchResultButton
                  key={entry.path}
                  rootPath={currentLocation?.path ?? ''}
                  path={joinPath(currentLocation?.path ?? '', entry.path)}
                  name={entry.name}
                  isDir={entry.isDir}
                  highlightedName={<Highlighted text={entry.name} query={query} />}
                  onPick={() => handlePick(entry)}
                />
              ))}
            </List>
          )}
        </Popover>
      </Box>
      {progressText ? (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
        >
          {progressText}
        </Typography>
      ) : null}
      {fulltextOn ? (
        <Tooltip title={t('searchContents')}>
          <IconButton
            size="small"
            color={contentMode ? 'primary' : 'default'}
            aria-label={t('searchContents')}
            aria-pressed={contentMode}
            onClick={() => {
              setContentMode((v) => !v);
              dismissSearch();
            }}
          >
            <ManageSearchIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      ) : null}
      <Tooltip title={t('advancedSearch')}>
        <IconButton
          size="small"
          aria-label={t('advancedSearch')}
          onClick={() => {
            dismissSearch();
            if (advancedFailed) retryAdvanced();
            else {
              setAdvancedEverOpened(true);
              setAdvancedOpen(true);
            }
          }}
        >
          <TuneIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {advancedEverOpened ? (
        <ErrorBoundary
          resetKey={advancedAttempt}
          onError={() => setAdvancedFailed(true)}
          fallback={
            <Alert
              severity="error"
              sx={{
                position: 'absolute',
                top: '100%',
                right: 0,
                zIndex: 1300,
                mt: 0.5,
                width: 320,
                maxWidth: '90vw',
                boxShadow: 3,
              }}
              action={
                <Button color="inherit" size="small" onClick={retryAdvanced}>
                  {t('retry')}
                </Button>
              }
            >
              {t('errorOccurred')}
            </Alert>
          }
        >
          <Suspense fallback={null}>
            <AdvancedSearchDialog
              open={advancedOpen}
              onClose={() => setAdvancedOpen(false)}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </Box>
  );
}
