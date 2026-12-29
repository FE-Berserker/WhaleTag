import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, IconButton, Popover, Stack, Tooltip } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import TuneIcon from '@mui/icons-material/Tune';

import type { ViewMode } from '../../shared/whale-meta';
import type { SortState, SortKey } from '-/hooks/DirectoryContentContextProvider';
import type { ListRowDensity } from '-/reducers/settings';

import { SortControl } from './file-list-header/SortControl';
import { ZoomControls } from './file-list-header/ZoomControls';
import { DisplayToggles } from './file-list-header/DisplayToggles';
import { ViewSwitcher } from './file-list-header/ViewSwitcher';
import { SelectionSummary } from './file-list-header/SelectionSummary';

/** Compact layouts use the very same display controls, including zoom bounds. */
function AppearancePopover({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = t('settingsAppearance');
  return (
    <>
      <Tooltip title={label}>
        <IconButton
          size="small"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={Boolean(anchor)}
          onClick={(event) => setAnchor(event.currentTarget)}
        >
          <TuneIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        transformOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Stack role="dialog" aria-label={label} direction="row" sx={{ p: 1, gap: 1, alignItems: 'center' }}>
          {children}
        </Stack>
      </Popover>
    </>
  );
}

export interface FileListHeaderProps {
  // —— Sort ——
  sort: SortState;
  /** Called with the same shape used to update the context. The component
   *  internally implements toggle-dir on the same key. H.23 P1-2: this same
   *  pair is also pushed down into `RowColumnLabels`, where each sortable
   *  column header is its own `<Button>` that toggles direction on a
   *  second click. The auxiliary `Sort` menu at the top of the toolbar
   *  (and its `changeSort` reducer-equivalent below) keeps working as a
   *  fallback entry point for keyboard / a11y users. */
  setSort: (next: SortState) => void;
  /** List of sortable keys; rendered in the sort menu in this order. */
  sortKeys: readonly SortKey[];
  // —— View toggle ——
  viewMode: ViewMode;
  setViewMode: (m: ViewMode) => void;
  /**
   * Offered for a location that takes part in folder sharing only: adds the
   * workbench (its share board, docs/22 §6.2) to the view switcher. Absent →
   * no such toggle, exactly the views every other location has.
   */
  workbench?: boolean;
  // —— Zoom (grid + gallery only) ——
  entrySize: number;
  setEntrySize: (n: number) => void;
  minEntrySize: number;
  maxEntrySize: number;
  entrySizeStep: number;
  // —— H.23 P1-3: list-row density preset. Drives row height via the
  // `rowHeightFromDensity` helper in FileList. Only the list view consumes
  // the change — grid / gallery keep their own sizing — so FileListHeader
  // renders the toggle inside the existing toolbar near the view toggle. ——
  listRowDensity: ListRowDensity;
  onChangeListRowDensity: (d: ListRowDensity) => void;
  // —— Selection ——
  /** Selected rows that remain visible after the active tag/search filter. */
  selectedCount: number;
  /** Selected rows hidden by the filter; never included in bulk commands. */
  hiddenSelectedCount: number;
  onClearSelection: () => void;
  // —— H.23 P2-1 zebra striping toggle. Top-bar IconButton flips a single
  // boolean; the actual styling happens in Row.sx based on `cellData.listZebra`. ——
  listZebra: boolean;
  onToggleListZebra: () => void;
  // —— H.23 P2-3 date format toggle (absolute / relative). ——
  listDateFormat: 'absolute' | 'relative';
  onToggleListDateFormat: () => void;
  // —— Gallery tag overlay toggle. ——
  galleryShowTags: boolean;
  onToggleGalleryShowTags: () => void;
}

/**
 * Sticky top toolbar: clear-selection, sort dropdown, display toggles, view
 * toggle, and the selected-count display. Everything is purely presentational
 * — the caller owns all state and provides handlers.
 *
 * H.23 P0-1: extracted from FileList.tsx. The component holds exactly one
 * piece of UI state (`headerWidth`, fed by its own ResizeObserver); selection
 * / sort / view / zoom all live in the parent. Each control is a sibling
 * module in `./file-list-header/` with its own co-located test:
 *
 *   SortControl       field dropdown + direction
 *   ZoomControls      grid / gallery cell-size steps
 *   DisplayToggles    gallery tag overlay, list density, zebra, date format
 *   ViewSwitcher      perspective toggles + the narrow-width overflow menu
 *   SelectionSummary  "N selected / N hidden" caption
 *
 * `RowColumnLabels` (the list view's column strip) and the column-width
 * bounds live in the same folder; `FileList` renders that strip itself, right
 * above the rows.
 */
function FileListHeader(props: FileListHeaderProps) {
  const {
    sort,
    setSort,
    sortKeys,
    viewMode,
    setViewMode,
    workbench = false,
    entrySize,
    setEntrySize,
    minEntrySize,
    maxEntrySize,
    entrySizeStep,
    listRowDensity,
    onChangeListRowDensity,
    listZebra,
    onToggleListZebra,
    listDateFormat,
    onToggleListDateFormat,
    galleryShowTags,
    onToggleGalleryShowTags,
    selectedCount,
    hiddenSelectedCount,
    onClearSelection,
  } = props;
  const { t } = useTranslation();

  // Measure the header (= workspace column) width so the view switcher shows
  // every perspective inline when there's room and folds the specialized ones
  // into the overflow menu when narrow. Start at Infinity so the first paint
  // shows everything (no flash of folded items). Mirrors FileToolbar.
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [headerWidth, setHeaderWidth] = useState(Infinity);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setHeaderWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The available width depends on the sidebar as well as the window. Keep
  // horizontal padding constant so folding cannot change the measured width.
  const compact = headerWidth < 560;
  const splitSummary = headerWidth < 380;
  const viewLayout = headerWidth < 264
    ? 'menu'
    : headerWidth < (workbench ? 760 : 720) ? 'primary' : 'all';
  const display = viewMode === 'list' || viewMode === 'grid' || viewMode === 'gallery' ? (
    <>
      {viewMode !== 'list' ? (
        <ZoomControls
          entrySize={entrySize}
          setEntrySize={setEntrySize}
          minEntrySize={minEntrySize}
          maxEntrySize={maxEntrySize}
          entrySizeStep={entrySizeStep}
        />
      ) : null}
      <DisplayToggles
        viewMode={viewMode}
        galleryShowTags={galleryShowTags}
        onToggleGalleryShowTags={onToggleGalleryShowTags}
        listRowDensity={listRowDensity}
        onChangeListRowDensity={onChangeListRowDensity}
        listZebra={listZebra}
        onToggleListZebra={onToggleListZebra}
        listDateFormat={listDateFormat}
        onToggleListDateFormat={onToggleListDateFormat}
      />
    </>
  ) : null;

  return (
    <Stack
      ref={headerRef}
      data-testid="file-list-header"
      direction="row"
      sx={{
        px: 1,
        py: 0.5,
        borderBottom: 1,
        borderColor: 'divider',
        position: 'sticky',
        top: 0,
        bgcolor: 'background.paper',
        zIndex: 1,
        alignItems: 'center',
        minWidth: 0,
        flexShrink: 0,
        flexWrap: 'wrap',
        columnGap: compact ? 0.5 : 1,
        rowGap: 0.25,
      }}
    >
      <Box sx={{ width: compact ? 30 : 42 }}>
        {selectedCount + hiddenSelectedCount > 0 ? (
          <Tooltip title={t('clearSelection')}>
            <IconButton size="small" aria-label={t('clearSelection')} onClick={onClearSelection}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        ) : null}
      </Box>

      {/* Unified sort control (field dropdown + direction), shared by both
          views. Hidden for TagCloud + KnowledgeGraph: those views don't render
          file rows at all (they visualize tags / tag↔file relations), so a
          name/size/modified sort is meaningless. The column-header sort
          buttons in `RowColumnLabels` are already gated by `viewMode === 'list'`
          at the call site, so this is the only Sort entry point that needs an
          explicit viewMode guard here. */}
      {viewMode !== 'tagcloud' && viewMode !== 'knowledge-graph' && viewMode !== 'workbench' ? (
        <SortControl sort={sort} setSort={setSort} sortKeys={sortKeys} compact={splitSummary} />
      ) : null}

      <Box sx={{ flex: 1 }} />

      {compact && display ? <AppearancePopover>{display}</AppearancePopover> : display}

      <ViewSwitcher
        viewMode={viewMode}
        setViewMode={setViewMode}
        workbench={workbench}
        layout={viewLayout}
      />

      <SelectionSummary
        selectedCount={selectedCount}
        hiddenSelectedCount={hiddenSelectedCount}
        ownLine={splitSummary}
      />
    </Stack>
  );
}

// Memoized: the parent (FileList) re-renders on every selection / scroll tick,
// but FileListHeader only depends on sort/view/density/zoom state. As long as
// FileList passes stable callbacks (handleChangeListRowDensity / setSort — see
// FileList.tsx) the header skips re-render when those haven't changed.
export default memo(FileListHeader);
