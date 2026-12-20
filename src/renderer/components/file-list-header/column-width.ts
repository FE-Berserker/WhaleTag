/**
 * Width bounds of the resizable list columns, and the clamp that both the
 * drag preview and the committed value go through (docs/05 §6a).
 *
 * Consumers: `useColumnResizeGesture` (the header strip's handles) and
 * `FileList`, which clamps the persisted value once more at the call site.
 */

/** Shared preview/commit bounds; generous name column, tight size column. */
export const LIST_COLUMN_BOUNDS: Record<
  'name' | 'size' | 'modified',
  { min: number; max: number }
> = {
  name: { min: 120, max: 600 },
  size: { min: 48, max: 128 },
  modified: { min: 64, max: 200 },
};

/** The columns that carry a resize handle on their right edge. */
export type ResizableColumnKey = 'name' | 'size' | 'modified';

export function clampColumnWidth(
  columnKey: keyof typeof LIST_COLUMN_BOUNDS,
  width: number
): number {
  const bounds = LIST_COLUMN_BOUNDS[columnKey];
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(width)));
}
