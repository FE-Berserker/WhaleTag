/** Name, tags and metadata below the preview. */
export const GRID_CELL_FOOTER = 84;
export const GRID_CELL_GAP = 8;

export interface GridViewport {
  width: number;
  height: number;
  scrollbar: number;
}

/** Reserve a vertical scrollbar only when full-width rows already overflow. */
export function gridLayout(viewport: GridViewport | null, entrySize: number, count: number) {
  const gridRowHeight = entrySize + GRID_CELL_FOOTER;
  if (!viewport) return { gridRowHeight, gridColumns: 1, gridColumnWidth: entrySize };
  const columnsFor = (width: number) =>
    Math.max(1, Math.floor((width + GRID_CELL_GAP) / (entrySize + GRID_CELL_GAP)));
  const { width, height, scrollbar } = viewport;
  const rows = Math.ceil(count / columnsFor(width));
  const available = rows * gridRowHeight > height ? Math.max(1, width - scrollbar) : width;
  const gridColumns = columnsFor(available);
  const gridColumnWidth = Math.floor(available / gridColumns);
  return { gridRowHeight, gridColumns, gridColumnWidth };
}
