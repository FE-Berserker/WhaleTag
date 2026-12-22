import { memo, useCallback, useMemo } from 'react';
import { Box } from '@mui/material';
import { Grid, type CellComponentProps } from 'react-window';
import type { DirEntry } from '../../shared/ipc-types';
import EntryCard from '-/components/EntryCard';
import type { FileCellData } from '-/components/file-cell';

const CARD_GAP = 8;
const COLUMN_WIDTH = 220 + CARD_GAP;
// Three single-line tag chips plus the card's minimum height and bottom gap.
// Grid row heights are fixed by react-window, so leave enough room for the
// EntryCard's bounded (MAX_TAGS_PER_CARD=3) tag area instead of clipping it.
const STRIP_HEIGHT = 148;
const DEFAULT_VIEWPORT_WIDTH = 800;

export interface EntryCardStripProps {
  entries: DirEntry[];
  data: FileCellData;
  renderContextMenu?: (entry: DirEntry, x: number, y: number) => void;
}

type StripData = EntryCardStripProps;

/** One absolutely-positioned visible card in the horizontal window. */
function StripCell({
  columnIndex,
  style,
  entries,
  data,
  renderContextMenu,
}: CellComponentProps<StripData>) {
  const entry = entries[columnIndex];
  if (!entry) return null;
  return (
    <Box style={style} sx={{ boxSizing: 'border-box', pr: `${CARD_GAP}px` }}>
      <EntryCard entry={entry} data={data} renderContextMenu={renderContextMenu} />
    </Box>
  );
}

/**
 * Horizontal virtualization for Matrix / Gantt triage trays. A one-row Grid
 * bounds mounted cards by viewport width instead of total entry count. Parent
 * drop targets stay outside the window, so their behavior is unchanged.
 */
function EntryCardStrip({ entries, data, renderContextMenu }: EntryCardStripProps) {
  const cellProps = useMemo(
    () => ({ entries, data, renderContextMenu }),
    [entries, data, renderContextMenu]
  );
  const columnKey = useCallback(
    ({ columnIndex, data }: { columnIndex: number; data: StripData }) =>
      data.entries[columnIndex]?.path ?? columnIndex,
    []
  );

  return (
    <Grid
      data-testid="entry-card-strip"
      cellComponent={StripCell}
      cellProps={cellProps}
      columnCount={entries.length}
      columnKey={columnKey}
      columnWidth={COLUMN_WIDTH}
      rowCount={1}
      rowHeight={STRIP_HEIGHT}
      defaultWidth={DEFAULT_VIEWPORT_WIDTH}
      defaultHeight={STRIP_HEIGHT}
      overscanCount={2}
      style={{
        width: '100%',
        height: STRIP_HEIGHT,
        overflowX: 'auto',
        overflowY: 'hidden',
      }}
    />
  );
}

export default memo(EntryCardStrip);
