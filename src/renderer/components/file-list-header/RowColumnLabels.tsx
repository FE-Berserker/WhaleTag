import { memo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Checkbox,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  Typography,
} from '@mui/material';

import type { SortState, SortKey } from '-/hooks/DirectoryContentContextProvider';

import type { ResizableColumnKey } from './column-width';
import { SortableHeader } from './SortableHeader';
import { useColumnResizeGesture } from './useColumnResizeGesture';

export interface RowColumnLabelsProps {
  selectAllState: 'checked' | 'indeterminate' | 'unchecked';
  onToggleSelectAll: () => void;
  disabled: boolean;
  /** Pre-translated column header captions. The caller applies i18n so this
   *  file stays free of any text-formatting policy. */
  labels: { name: string; tags: string; size: string; modified: string };
  /** List-row thumbnail size; reserves the matching space before the name. */
  thumbSize: number;
  sort: SortState;
  setSort: (next: SortState) => void;
  // H.23 P1-5 column plumbing.
  columnWidths: { name: number; size: number; modified: number };
  hiddenColumns: readonly string[];
  /** Preserve checked preferences for columns omitted only to fit this width. */
  preferredHidden?: readonly string[];
  endAction?: ReactNode;
  setColumnWidth: (
    columnId: 'name' | 'size' | 'modified',
    widthPx: number
  ) => void;
  toggleColumn: (columnId: string) => void;
}

/**
 * List-view column header: tri-state select-all checkbox + 5 column captions.
 * Mirrors the Row layout (pl: 1 + checkbox + thumb + name + tags + size +
 * modified) so labels align with row content.
 *
 * H.23 P0-1: extracted from FileList.tsx (was inline above the VirtualList).
 * Lives in `file-list-header/` beside the toolbar's parts: the same
 * presentational header stack. `FileList` renders it right above the rows.
 *
 * P2-2: memoized. It sits in FileList's render tree, which re-renders on every
 * selection tick / thumbnail arrival; as long as FileList passes stable props
 * (`useListColumnLabels` captions, `handleColumnWidth` / `handleToggleColumn`,
 * the persisted `columnWidths` / `hiddenColumns` objects) the strip is skipped.
 * The drag preview is local state (the `useColumnResizeGesture` hook), so
 * memoization never hides a gesture.
 */
export const RowColumnLabels = memo(function RowColumnLabels(
  props: RowColumnLabelsProps
) {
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
    preferredHidden = hiddenColumns,
    endAction,
    setColumnWidth,
    toggleColumn,
  } = props;
  const {
    renderedColumnWidths,
    columnWidthPreview,
    onResizePointerDown,
    onResizePointerMove,
    finishResize,
  } = useColumnResizeGesture(columnWidths, setColumnWidth);

  // Shared by the three sortable column buttons: clicking the active column
  // flips its direction, picking another column starts ascending.
  const changeSort = (key: SortKey) => {
    const dir: SortState['dir'] =
      sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc';
    setSort({ key, dir });
  };
  // The arrow icon is decorative; the columnheader role carries the sort
  // state for assistive tech (aria-sort is only valid on that role).
  const ariaSort = (key: SortKey): 'ascending' | 'descending' | undefined =>
    sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined;

  // Right-click menu anchor (column-visibility toggle menu). null = closed.
  const [menuAnchor, setMenuAnchor] = useState<{
    x: number;
    y: number;
  } | null>(null);
  // The handles are 6 px hit zones on a column's right edge. Found only
  // through the cursor shape, they were easy to miss: a column that has a
  // neighbour now shows a faint divider, which takes the accent colour while
  // the pointer is over the column or a drag is running (docs/05 §6a). The
  // last column's line would sit on the strip's own edge, so it appears only
  // then. Mouse events, not pointer events: a tap must not leave it lit.
  const [hoveredColumnKey, setHoveredColumnKey] =
    useState<ResizableColumnKey | null>(null);
  const lastResizableColumn: ResizableColumnKey = !hiddenColumns.includes(
    'modified'
  )
    ? 'modified'
    : !hiddenColumns.includes('size')
      ? 'size'
      : 'name';

  // Render the handle inline rather than as a nested component type: local
  // preview updates must not remount the captured element mid-drag.
  const renderResizeHandle = (columnKey: ResizableColumnKey) => {
    const highlighted =
      hoveredColumnKey === columnKey ||
      columnWidthPreview?.columnKey === columnKey;
    const atStripEdge = columnKey === lastResizableColumn;
    return (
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
        }}
        aria-label={t('columnResizeHandle', { column: columnKey })}
      >
        {/* The hit zone itself stays transparent; what the user sees is this
            hairline. A real node rather than a pseudo-element, so tests can
            ask for its computed style. */}
        <Box
          data-testid={`column-divider-${columnKey}`}
          sx={{
            position: 'absolute',
            left: '50%',
            top: '20%',
            bottom: '20%',
            width: 1,
            transform: 'translateX(-50%)',
            backgroundColor: highlighted ? 'primary.main' : 'divider',
            opacity: atStripEdge && !highlighted ? 0 : 1,
            pointerEvents: 'none',
            transition: 'background-color 120ms ease, opacity 120ms ease',
          }}
        />
      </Box>
    );
  };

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
      data-testid="list-column-labels"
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
        aria-sort={ariaSort('name')}
        onMouseEnter={() => setHoveredColumnKey('name')}
        onMouseLeave={() => setHoveredColumnKey(null)}
        sx={{
          display: hiddenColumns.includes('name') ? 'none' : 'flex',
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
        noWrap
        sx={{ flex: 1, minWidth: 0, fontWeight: 600, pl: 0.5 }}
      >
        {labels.tags}
      </Typography>
      {!hiddenColumns.includes('size') ? (
        <Box
          role="columnheader"
          aria-sort={ariaSort('size')}
          onMouseEnter={() => setHoveredColumnKey('size')}
          onMouseLeave={() => setHoveredColumnKey(null)}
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
          aria-sort={ariaSort('modified')}
          onMouseEnter={() => setHoveredColumnKey('modified')}
          onMouseLeave={() => setHoveredColumnKey(null)}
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
      {endAction}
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
          const hidden = preferredHidden.includes(cid);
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
