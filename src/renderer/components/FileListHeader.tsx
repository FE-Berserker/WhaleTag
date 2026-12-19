import { memo, useCallback, useEffect, useRef, useState, type ElementType } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  Checkbox,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  type SxProps,
  type Theme,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import SortIcon from '@mui/icons-material/Sort';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import RemoveIcon from '@mui/icons-material/Remove';
import AddIcon from '@mui/icons-material/Add';
import ViewListIcon from '@mui/icons-material/ViewList';
import GridViewIcon from '@mui/icons-material/GridView';
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary';
// H.29: Kanban / Matrix are no longer top-level perspectives — they live
// inside the `'task'` perspective as a sub-switch, so their toolbar icons
// (`ViewKanbanIcon` / `WindowIcon`) moved out of the header. `AssignmentIcon`
// is the single Task perspective icon (the in-view SegmentedButton owns the
// Kanban vs. Matrix glyph).
import AssignmentIcon from '@mui/icons-material/Assignment';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import MapIcon from '@mui/icons-material/Map';
import CloudIcon from '@mui/icons-material/Cloud';
import HubIcon from '@mui/icons-material/Hub';
import DashboardIcon from '@mui/icons-material/Dashboard';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import DensitySmall from '@mui/icons-material/DensitySmall';
import DensityMedium from '@mui/icons-material/DensityMedium';
import DensityLarge from '@mui/icons-material/DensityLarge';
import BorderHorizontalIcon from '@mui/icons-material/BorderHorizontal';
import ScheduleIcon from '@mui/icons-material/Schedule';
import LabelIcon from '@mui/icons-material/Label';
import LabelOffIcon from '@mui/icons-material/LabelOff';

import type { ViewMode } from '../../shared/whale-meta';
import type { SortState, SortKey } from '-/hooks/DirectoryContentContextProvider';
import type { ListRowDensity } from '-/reducers/settings';

/** Shared preview/commit bounds; generous name column, tight size column. */
export const LIST_COLUMN_BOUNDS: Record<
  'name' | 'size' | 'modified',
  { min: number; max: number }
> = {
  name: { min: 120, max: 600 },
  size: { min: 48, max: 128 },
  modified: { min: 64, max: 200 },
};

function clampColumnWidth(
  columnKey: keyof typeof LIST_COLUMN_BOUNDS,
  width: number
): number {
  const bounds = LIST_COLUMN_BOUNDS[columnKey];
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(width)));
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
  // —— List-column header (consumed by `RowColumnLabels`) ——
  listSelectAllState: 'checked' | 'indeterminate' | 'unchecked';
  onToggleSelectAll: () => void;
  /** Number of visible rows (drives the select-all disabled state). */
  visibleCount: number;
  rowThumbSize: number;
  /** Pre-translated column header captions. The caller applies i18n so this
   *  file stays free of any text-formatting policy. */
  columnLabels: {
    name: string;
    tags: string;
    size: string;
    modified: string;
  };
  // —— H.23 P1-5: column-width + visibility plumbing. Pushed into
  // `RowColumnLabels`. The header's resize handle calls `setColumnWidth`
  // with a clamped px value; the right-click menu calls `toggleColumn`
  // with a column id. ——
  columnWidths: { name: number; size: number; modified: number };
  hiddenColumns: readonly string[];
  setColumnWidth: (columnId: 'name' | 'size' | 'modified', widthPx: number) => void;
  toggleColumn: (columnId: string) => void;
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
 * Sticky top toolbar: clear-selection, sort dropdown, view toggle, zoom, and
 * the selected-count display. Everything is purely presentational — the
 * caller owns all state and provides handlers.
 *
 * H.23 P0-1: extracted from FileList.tsx. The component holds exactly one
 * piece of UI state (`sortAnchor`) for the menu's anchor element; selection /
 * sort / view / zoom all live in the parent.
 */
// H.23 P1-2: sortable column button. Defined at module scope — inside
// `FileListHeader` it was a new component identity on every render, so React
// unmounted/remounted each header cell on any state change (focus loss, MUI
// ripple restart, extra commits while the user drags a column edge).
function SortableHeader({
  columnKey,
  label,
  sx,
  active,
  dir,
  sortByLabel,
  onSelect,
}: {
  columnKey: SortKey;
  label: string;
  sx?: SxProps<Theme>;
  active: boolean;
  dir: SortState['dir'];
  sortByLabel: string;
  onSelect: (key: SortKey) => void;
}) {
  return (
    <Button
      size="small"
      variant="text"
      disableRipple
      onClick={() => onSelect(columnKey)}
      endIcon={
        active ? (
          dir === 'asc' ? (
            <ArrowUpwardIcon fontSize="small" />
          ) : (
            <ArrowDownwardIcon fontSize="small" />
          )
        ) : undefined
      }
      sx={{
        minWidth: 0,
        px: 0.5,
        color: active ? 'primary.main' : 'text.primary',
        fontWeight: 600,
        fontSize: 'caption.fontSize',
        textTransform: 'none',
        justifyContent: 'flex-start',
        ...sx,
      }}
      aria-label={`${sortByLabel} ${label}`}
    >
      {label}
    </Button>
  );
}

export function SelectionSummary({
  selectedCount,
  hiddenSelectedCount,
}: {
  selectedCount: number;
  hiddenSelectedCount: number;
}) {
  const { t } = useTranslation();
  if (selectedCount + hiddenSelectedCount === 0) return null;
  return (
    <Box
      sx={{
        minWidth: 132,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <Typography variant="caption" color="text.secondary">
        {t('nSelected', { count: selectedCount })}
      </Typography>
      {hiddenSelectedCount > 0 ? (
        <Typography variant="caption" color="text.secondary">
          {t('nSelectedHidden', { count: hiddenSelectedCount })}
        </Typography>
      ) : null}
    </Box>
  );
}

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
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);
  const [viewMenuAnchor, setViewMenuAnchor] = useState<HTMLElement | null>(null);

  // The specialized perspectives fold into an overflow menu so the view
  // switcher never overflows the header at narrow window widths — list / grid
  // / gallery stay inline (the common file-browsing views). When a specialized
  // view is active, its icon shows on the overflow trigger (highlighted) so the
  // active perspective is always visible instead of buried in the menu. The
  // workbench is a perspective like the others; it only exists for a location
  // that takes part in folder sharing.
  const specializedViews: { value: ViewMode; Icon: ElementType; label: string }[] = [
    { value: 'task', Icon: AssignmentIcon, label: t('viewTask') },
    { value: 'calendar', Icon: CalendarMonthIcon, label: t('viewCalendar') },
    { value: 'folderviz', Icon: AccountTreeIcon, label: t('viewFolderViz') },
    { value: 'mapique', Icon: MapIcon, label: t('viewMapique') },
    { value: 'tagcloud', Icon: CloudIcon, label: t('viewTagCloud') },
    { value: 'knowledge-graph', Icon: HubIcon, label: t('viewKnowledgeGraph') },
  ];
  if (workbench) {
    specializedViews.push({ value: 'workbench', Icon: DashboardIcon, label: t('viewWorkbench') });
  }
  const activeSpecialized = specializedViews.find((v) => v.value === viewMode);
  const ActiveSpecializedIcon = activeSpecialized?.Icon;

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
  // Wide (≥720): everything inline. Narrow: list / grid / gallery inline + the
  // rest in the overflow menu. 720 ≈ where the 9 icons + the list column
  // headers stop fitting comfortably; the workbench adds one icon, so it needs
  // a little more room before it folds.
  const foldViews = headerWidth < (workbench ? 760 : 720);

  const closeSortMenu = useCallback(() => {
    setSortAnchor(null);
    // MUI Menu restores focus to the anchor button on close, which leaves the
    // button stuck in a visible focus/active state. Defer blurring so it runs
    // after MUI's focus restoration.
    requestAnimationFrame(() => {
      sortAnchor?.blur();
    });
  }, [sortAnchor]);

  const changeSort = (key: SortKey) => {
    const dir: SortState['dir'] =
      sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc';
    setSort({ key, dir });
  };

  return (
    <Stack
      ref={headerRef}
      direction="row"
      sx={{
        px: 2,
        py: 0.5,
        borderBottom: 1,
        borderColor: 'divider',
        position: 'sticky',
        top: 0,
        bgcolor: 'background.paper',
        zIndex: 1,
        alignItems: 'center',
        gap: 1,
      }}
    >
      <Box sx={{ width: 42 }}>
        {selectedCount + hiddenSelectedCount > 0 ? (
          <Tooltip title={t('clearSelection')}>
            <IconButton size="small" onClick={onClearSelection}>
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
        <>
          <Button
            size="small"
            color="inherit"
            startIcon={<SortIcon fontSize="small" />}
            endIcon={
              sort.dir === 'asc' ? (
                <ArrowUpwardIcon fontSize="small" />
              ) : (
                <ArrowDownwardIcon fontSize="small" />
              )
            }
            onClick={(e) => setSortAnchor(e.currentTarget)}
            sx={{ textTransform: 'none' }}
          >
            {t(sort.key)}
          </Button>
          <Menu
            open={sortAnchor !== null}
            anchorEl={sortAnchor}
            onClose={closeSortMenu}
          >
            {sortKeys.map((key) => (
              <MenuItem
                key={key}
                selected={sort.key === key}
                onClick={() => {
                  changeSort(key);
                  closeSortMenu();
                }}
              >
                <ListItemText>{t(key)}</ListItemText>
                {sort.key === key ? (
                  <ListItemIcon sx={{ ml: 1, minWidth: 0 }}>
                    {sort.dir === 'asc' ? (
                      <ArrowUpwardIcon fontSize="small" />
                    ) : (
                      <ArrowDownwardIcon fontSize="small" />
                    )}
                  </ListItemIcon>
                ) : null}
              </MenuItem>
            ))}
          </Menu>
        </>
      ) : null}

      <Box sx={{ flex: 1 }} />

      {/* Cell-size zoom (grid + gallery views). */}
      {viewMode === 'grid' || viewMode === 'gallery' ? (
        <>
          <Tooltip title={t('zoomOut')}>
            <span>
              <IconButton
                size="small"
                disabled={entrySize <= minEntrySize}
                onClick={() =>
                  setEntrySize(
                    Math.max(minEntrySize, entrySize - entrySizeStep)
                  )
                }
              >
                <RemoveIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t('zoomIn')}>
            <span>
              <IconButton
                size="small"
                disabled={entrySize >= maxEntrySize}
                onClick={() =>
                  setEntrySize(
                    Math.min(maxEntrySize, entrySize + entrySizeStep)
                  )
                }
              >
                <AddIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </>
      ) : null}

      {/* Gallery tag overlay toggle. */}
      {viewMode === 'gallery' ? (
        <Tooltip title={t(galleryShowTags ? 'hideGalleryTags' : 'showGalleryTags')}>
          <IconButton
            size="small"
            color={galleryShowTags ? 'primary' : 'default'}
            onClick={onToggleGalleryShowTags}
            aria-label={t(galleryShowTags ? 'hideGalleryTags' : 'showGalleryTags')}
            aria-pressed={galleryShowTags}
          >
            {galleryShowTags ? (
              <LabelIcon fontSize="small" />
            ) : (
              <LabelOffIcon fontSize="small" />
            )}
          </IconButton>
        </Tooltip>
      ) : null}

      {/* H.23 P1-3: list-row density (compact / normal / comfortable).
          Renders only for the list view — grid / gallery have their own
          cell sizing via `entrySize`. A 3-state ToggleButtonGroup lets the
          user pick row height 32 / 56 / 72 px; the actual height comes from
          `rowHeightFromDensity` in FileList. */}
      {viewMode === 'list' ? (
        <Tooltip title={t('listRowDensity')}>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={listRowDensity}
            onChange={(_e, d: 'compact' | 'normal' | 'comfortable' | null) => {
              // MUI passes `null` when the active toggle is clicked again;
              // we keep the current selection in that case (no clear).
              if (d) onChangeListRowDensity(d);
            }}
            sx={{ '& .MuiToggleButton-root': { px: 0.75, py: 0.125 } }}
          >
            <ToggleButton value="compact" aria-label={t('densityCompact')}>
              <DensitySmall fontSize="small" />
            </ToggleButton>
            <ToggleButton value="normal" aria-label={t('densityNormal')}>
              <DensityMedium fontSize="small" />
            </ToggleButton>
            <ToggleButton
              value="comfortable"
              aria-label={t('densityComfortable')}
            >
              <DensityLarge fontSize="small" />
            </ToggleButton>
          </ToggleButtonGroup>
        </Tooltip>
      ) : null}

      {/* H.23 P2-1: zebra-stripe toggle. List-only (grid has its own card
          rendering, not a per-row tint). Single IconButton that flips a
          boolean; visual style lives in Row.sx. */}
      {viewMode === 'list' ? (
        <Tooltip title={t('listZebra')}>
          <IconButton
            size="small"
            color={listZebra ? 'primary' : 'default'}
            onClick={onToggleListZebra}
            aria-label={t('listZebra')}
            aria-pressed={listZebra}
          >
            <BorderHorizontalIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      ) : null}

      {/* H.23 P2-3: relative-time toggle. List-only (grid / map etc.
          don't show a modified column). One IconButton; visual = primary
          color when 'relative' is active. */}
      {viewMode === 'list' ? (
        <Tooltip title={t('listDateFormat')}>
          <IconButton
            size="small"
            color={listDateFormat === 'relative' ? 'primary' : 'default'}
            onClick={onToggleListDateFormat}
            aria-label={t('listDateFormat')}
            aria-pressed={listDateFormat === 'relative'}
          >
            <ScheduleIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      ) : null}

      {/* View toggle. Wide (workspace ≥720): every perspective inline.
          Narrow: list / grid / gallery inline + the specialized ones in the
          overflow menu so the switcher never overflows the header. */}
      <ToggleButtonGroup
        size="small"
        exclusive
        value={viewMode}
        onChange={(_e, mode: ViewMode | null) => {
          if (mode) setViewMode(mode);
        }}
      >
        <ToggleButton value="list" aria-label={t('viewList')} sx={{ px: 1, py: 0.25 }}>
          <Tooltip title={t('viewList')}>
            <ViewListIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        <ToggleButton value="grid" aria-label={t('viewGrid')} sx={{ px: 1, py: 0.25 }}>
          <Tooltip title={t('viewGrid')}>
            <GridViewIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        <ToggleButton value="gallery" aria-label={t('viewGallery')} sx={{ px: 1, py: 0.25 }}>
          <Tooltip title={t('viewGallery')}>
            <PhotoLibraryIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        {!foldViews
          ? specializedViews.map((v) => {
              const Icon = v.Icon;
              return (
                <ToggleButton key={v.value} value={v.value} aria-label={v.label} sx={{ px: 1, py: 0.25 }}>
                  <Tooltip title={v.label}>
                    <Icon fontSize="small" />
                  </Tooltip>
                </ToggleButton>
              );
            })
          : null}
      </ToggleButtonGroup>
      {foldViews ? (
        <>
          {/* Overflow for the specialized perspectives. Shows the active one's
              icon (highlighted) so it's never hidden, else a "more" glyph. */}
          <Tooltip title={activeSpecialized ? activeSpecialized.label : t('more')}>
            <IconButton
              size="small"
              data-testid="view-overflow"
              color={activeSpecialized ? 'primary' : 'default'}
              aria-label={activeSpecialized ? activeSpecialized.label : t('more')}
              aria-haspopup="menu"
              onClick={(e) => setViewMenuAnchor(e.currentTarget)}
            >
              {ActiveSpecializedIcon ? (
                <ActiveSpecializedIcon fontSize="small" />
              ) : (
                <MoreHorizIcon fontSize="small" />
              )}
            </IconButton>
          </Tooltip>
          <Menu
            open={Boolean(viewMenuAnchor)}
            anchorEl={viewMenuAnchor}
            onClose={() => setViewMenuAnchor(null)}
            slotProps={{ list: { dense: true } }}
          >
            {specializedViews.map((v) => {
              const Icon = v.Icon;
              return (
                <MenuItem
                  key={v.value}
                  selected={viewMode === v.value}
                  onClick={() => {
                    setViewMode(v.value);
                    setViewMenuAnchor(null);
                  }}
                >
                  <ListItemIcon>
                    <Icon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{v.label}</ListItemText>
                </MenuItem>
              );
            })}
          </Menu>
        </>
      ) : null}

      <SelectionSummary
        selectedCount={selectedCount}
        hiddenSelectedCount={hiddenSelectedCount}
      />
    </Stack>
  );
}

// Memoized: the parent (FileList) re-renders on every selection / scroll tick,
// but FileListHeader only depends on sort/view/density/column state. As long as
// FileList passes stable callbacks (handleColumnWidth / handleToggleColumn /
// handleChangeListRowDensity / setSort — see FileList.tsx) the header skips
// re-render when those haven't changed.
export default memo(FileListHeader);

/**
 * List-view column header: tri-state select-all checkbox + 5 column captions.
 * Mirrors the Row layout (pl: 1 + checkbox + thumb + name + tags + size +
 * modified) so labels align with row content.
 *
 * H.23 P0-1: extracted from FileList.tsx (was inline above the VirtualList).
 * Lives in FileListHeader.tsx because it's part of the same presentational
 * header stack.
 *
 * P2-2: memoized. It sits in FileList's render tree, which re-renders on every
 * selection tick / thumbnail arrival; as long as FileList passes stable props
 * (`useListColumnLabels` captions, `handleColumnWidth` / `handleToggleColumn`,
 * the persisted `columnWidths` / `hiddenColumns` objects) the strip is skipped.
 * The drag preview is local state, so memoization never hides a gesture.
 */
export const RowColumnLabels = memo(function RowColumnLabels(props: {
  selectAllState: 'checked' | 'indeterminate' | 'unchecked';
  onToggleSelectAll: () => void;
  disabled: boolean;
  thumbSize: number;
  labels: { name: string; tags: string; size: string; modified: string };
  sort: SortState;
  setSort: (next: SortState) => void;
  // H.23 P1-5 column plumbing.
  columnWidths: { name: number; size: number; modified: number };
  hiddenColumns: readonly string[];
  setColumnWidth: (
    columnId: 'name' | 'size' | 'modified',
    widthPx: number
  ) => void;
  toggleColumn: (columnId: string) => void;
}) {
  const { t } = useTranslation();
  const {
    selectAllState,
    onToggleSelectAll,
    disabled,
    thumbSize,
    labels,
    sort,
    setSort,
    columnWidths,
    hiddenColumns,
    setColumnWidth,
    toggleColumn,
  } = props;

  // Shared by the three sortable column buttons: clicking the active column
  // flips its direction, picking another column starts ascending.
  const changeSort = (key: SortKey) => {
    const dir: SortState['dir'] =
      sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc';
    setSort({ key, dir });
  };

  // Column resizing is a local visual gesture until pointerup. The persisted
  // callback retains its original contract (including the caller's clamp), but
  // runs once with the final value instead of on every pointermove.
  // A type alias (not `NonNullable<typeof dragStateRef.current>`) keeps the
  // gesture shape nameable: React's RefObject<T> current is `T | null`, and
  // `NonNullable<null>` collapses to `never` when the ref's generic is loose.
  type ColumnResizeDrag = {
    columnKey: 'name' | 'size' | 'modified';
    element: HTMLElement;
    pointerId: number;
    startX: number;
    startWidth: number;
    fallbackListeners?: {
      pointerUp: (event: PointerEvent) => void;
      pointerCancel: (event: PointerEvent) => void;
    };
  };
  const dragStateRef = useRef<ColumnResizeDrag | null>(null);
  const [columnWidthPreview, setColumnWidthPreview] = useState<{
    columnKey: 'name' | 'size' | 'modified';
    width: number;
  } | null>(null);
  const renderedColumnWidths = columnWidthPreview
    ? { ...columnWidths, [columnWidthPreview.columnKey]: columnWidthPreview.width }
    : columnWidths;
  // Right-click menu anchor (column-visibility toggle menu). null = closed.
  const [menuAnchor, setMenuAnchor] = useState<{
    x: number;
    y: number;
  } | null>(null);

  // Capture keeps the gesture on this handle even when the pointer leaves it.
  // Only a failed capture needs temporary window up/cancel listeners; those
  // are removed by every finish/cancel/unmount path below.
  const onResizePointerDown =
    (columnKey: 'name' | 'size' | 'modified') =>
    (e: React.PointerEvent<HTMLElement>) => {
      if (dragStateRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const element = e.currentTarget;
      const drag: ColumnResizeDrag = {
        columnKey,
        element,
        pointerId: e.pointerId,
        startX: e.clientX,
        startWidth: columnWidths[columnKey],
      };
      dragStateRef.current = drag;
      try {
        element.setPointerCapture(e.pointerId);
      } catch {
        const pointerUp = (event: PointerEvent) => finishResize(event, true);
        const pointerCancel = (event: PointerEvent) =>
          finishResize(event, false);
        drag.fallbackListeners = { pointerUp, pointerCancel };
        window.addEventListener('pointerup', pointerUp);
        window.addEventListener('pointercancel', pointerCancel);
      }
      document.body.style.cursor = 'col-resize';
    };

  const onResizePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setColumnWidthPreview({
      columnKey: drag.columnKey,
      width: clampColumnWidth(
        drag.columnKey,
        drag.startWidth + (e.clientX - drag.startX)
      ),
    });
  };

  const finishResize = (
    e: Pick<PointerEvent, 'pointerId' | 'clientX'>,
    commit: boolean,
    releaseCapture = true
  ) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const finalWidth = clampColumnWidth(
      drag.columnKey,
      drag.startWidth + (e.clientX - drag.startX)
    );
    if (drag.fallbackListeners) {
      window.removeEventListener('pointerup', drag.fallbackListeners.pointerUp);
      window.removeEventListener(
        'pointercancel',
        drag.fallbackListeners.pointerCancel
      );
      drag.fallbackListeners = undefined;
    }
    dragStateRef.current = null;
    setColumnWidthPreview(null);
    document.body.style.cursor = '';
    if (releaseCapture) {
      try {
        drag.element.releasePointerCapture(drag.pointerId);
      } catch {
        // Capture may already have been released by the browser.
      }
    }
    // A down/up click or a drag that returns to its origin has no new setting
    // to persist. Cancellation and lost capture restore the controlled value.
    if (commit && finalWidth !== drag.startWidth) {
      setColumnWidth(drag.columnKey, finalWidth);
    }
  };

  useEffect(
    () => () => {
      const drag = dragStateRef.current;
      dragStateRef.current = null;
      document.body.style.cursor = '';
      if (drag) {
        if (drag.fallbackListeners) {
          window.removeEventListener(
            'pointerup',
            drag.fallbackListeners.pointerUp
          );
          window.removeEventListener(
            'pointercancel',
            drag.fallbackListeners.pointerCancel
          );
          drag.fallbackListeners = undefined;
        }
        try {
          drag.element.releasePointerCapture(drag.pointerId);
        } catch {
          // The element may already have lost capture during unmount.
        }
      }
    },
    []
  );

  // Render the handle inline rather than as a nested component type: local
  // preview updates must not remount the captured element mid-drag.
  const renderResizeHandle = (columnKey: 'name' | 'size' | 'modified') => (
    <Box
      data-testid={`column-resize-${columnKey}`}
      onPointerDown={onResizePointerDown(columnKey)}
      onPointerMove={onResizePointerMove}
      onPointerUp={(e) => finishResize(e, true)}
      onPointerCancel={(e) => finishResize(e, false)}
      onLostPointerCapture={(e) => finishResize(e, false, false)}
      sx={{
        position: 'absolute',
        right: 0,
        top: 0,
        bottom: 0,
        width: 6,
        cursor: 'col-resize',
        touchAction: 'none',
        zIndex: 1,
        // Tiny invisible hit zone for the resize gesture; visible only on hover.
        '&:hover': { backgroundColor: 'action.hover' },
      }}
      aria-label={t('columnResizeHandle', { column: columnKey })}
    />
  );

  // Right-click anywhere on the header bar opens a visibility-toggle menu.
  // Clicking outside or selecting close it.
  const onHeaderContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuAnchor({ x: e.clientX, y: e.clientY });
  };
  const closeMenu = () => setMenuAnchor(null);

  return (
    <Stack
      direction="row"
      onContextMenu={onHeaderContextMenu}
      sx={{
        alignItems: 'center',
        px: 1,
        py: 0.25,
        borderBottom: 1,
        borderColor: 'divider',
        bgcolor: 'background.default',
        userSelect: 'none',
      }}
    >
      <Checkbox
        size="small"
        checked={selectAllState === 'checked'}
        indeterminate={selectAllState === 'indeterminate'}
        onChange={onToggleSelectAll}
        disabled={disabled}
        slotProps={{ input: { 'aria-label': t('selectAll') } }}
        sx={{ py: 0, mr: 0.5 }}
      />
      <Box sx={{ minWidth: thumbSize + 8 }} />
      {/* H.23 P2-6: each column header carries role="columnheader" so
          screen readers + axe-core can verify the table-like structure. */}
      <Box
        role="columnheader"
        sx={{
          position: 'relative',
          flex: '0 1 30%',
          flexBasis: renderedColumnWidths.name,
          flexShrink: 0,
          minWidth: 0,
        }}
      >
        <SortableHeader
          columnKey="name"
          label={labels.name}
          sx={{ flex: 1, minWidth: 0, pl: 0.5 }}
          active={sort.key === 'name'}
          dir={sort.dir}
          sortByLabel={t('sortBy')}
          onSelect={changeSort}
        />
        {renderResizeHandle('name')}
      </Box>
      <Typography
        role="columnheader"
        variant="caption"
        sx={{ flex: 1, fontWeight: 600, pl: 0.5 }}
      >
        {labels.tags}
      </Typography>
      {!hiddenColumns.includes('size') ? (
        <Box
          role="columnheader"
          sx={{
            position: 'relative',
            flex: '0 0 auto',
            width: renderedColumnWidths.size,
            minWidth: 0,
            flexShrink: 0,
          }}
        >
          <SortableHeader
            columnKey="size"
            label={labels.size}
            sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-end' }}
            active={sort.key === 'size'}
            dir={sort.dir}
            sortByLabel={t('sortBy')}
            onSelect={changeSort}
          />
          {renderResizeHandle('size')}
        </Box>
      ) : null}
      {!hiddenColumns.includes('modified') ? (
        <Box
          role="columnheader"
          sx={{
            position: 'relative',
            flex: '0 0 auto',
            width: renderedColumnWidths.modified,
            minWidth: 0,
            flexShrink: 0,
          }}
        >
          <SortableHeader
            columnKey="modified"
            label={labels.modified}
            sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-end' }}
            active={sort.key === 'modified'}
            dir={sort.dir}
            sortByLabel={t('sortBy')}
            onSelect={changeSort}
          />
          {renderResizeHandle('modified')}
        </Box>
      ) : null}
      {/* H.23 P1-5: column-visibility menu (right-click anywhere on the
          header strip opens this). Items are checkboxes — clicking toggles
          `hiddenColumns` via `toggleColumn`. The `tags` column is the only
          one that *cannot* be hidden (it's the only `flex: 1` column and
          removing it would leave the layout broken); we render its entry
          disabled with a tooltip instead. */}
      <Menu
        open={menuAnchor !== null}
        onClose={closeMenu}
        anchorReference="anchorPosition"
        anchorPosition={
          menuAnchor ? { top: menuAnchor.y, left: menuAnchor.x } : undefined
        }
      >
        {(['name', 'tags', 'size', 'modified'] as const).map((cid) => {
          const isTags = cid === 'tags';
          const hidden = hiddenColumns.includes(cid);
          return (
            <MenuItem
              key={cid}
              disabled={isTags}
              onClick={() => {
                if (!isTags) toggleColumn(cid);
                closeMenu();
              }}
            >
              <Checkbox
                size="small"
                checked={isTags || !hidden}
                disabled={isTags}
                onClick={(e) => e.stopPropagation()}
                onChange={() => {
                  if (!isTags) toggleColumn(cid);
                }}
              />
              <ListItemText>{labels[cid]}</ListItemText>
            </MenuItem>
          );
        })}
      </Menu>
    </Stack>
  );
});
