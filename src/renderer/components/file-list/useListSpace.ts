import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { MIN_WIDTH, MAX_WIDTH } from '../properties-tray/useTrayResize';
import type { ResizableColumnKey } from '../file-list-header/column-width';

const MIN_LIST_WIDTH = 340;

interface ListSpace {
  columnWidths: Record<ResizableColumnKey, number>;
  hiddenColumns: readonly string[];
  thumbSize: number;
  trayWidth: number;
  showTray: boolean;
}

/** These are display values only. The column menu and the saved preferences
 *  still describe what the user wants once the workspace has room. */
export function fitListSpace(width: number, options: ListSpace) {
  const { columnWidths, hiddenColumns, thumbSize, trayWidth, showTray } = options;
  const compact = width > 0 && width < MIN_LIST_WIDTH + MIN_WIDTH;
  const maxTrayWidth = width && !compact ? Math.min(MAX_WIDTH, width - MIN_LIST_WIDTH) : MAX_WIDTH;
  if (!width) return { compact, maxTrayWidth, columnWidths, hiddenColumns };

  const tray = showTray && !compact ? Math.max(MIN_WIDTH, Math.min(maxTrayWidth, trayWidth)) : 0;
  // Row padding, checkbox, thumbnail slot, scrollbar allowance and flexible tags.
  const usable = width - tray - 24 - 42 - (thumbSize + 8) - 16;
  const tags = Math.min(80, Math.max(0, usable - 160));
  let remaining = usable - tags;
  const hidden = new Set(hiddenColumns);
  const preferredName = hidden.has('name') ? 0 : Math.min(columnWidths.name, 200);
  // Reserve the end of the compact header for the properties button.
  for (const key of ['size', 'modified'] as const) {
    if (hidden.has(key)) continue;
    if (compact || remaining - columnWidths[key] < preferredName) hidden.add(key);
    else remaining -= columnWidths[key];
  }
  const name = hidden.has('name') ? 0 : Math.max(0, Math.min(columnWidths.name, remaining));
  return {
    compact,
    maxTrayWidth,
    columnWidths: name === columnWidths.name ? columnWidths : { ...columnWidths, name },
    hiddenColumns: hidden.size === hiddenColumns.length ? hiddenColumns : [...hidden],
  };
}

/** Observe the stable workspace, including the tray. Measuring the remaining
 *  list here would let opening the tray trigger its own collapse. */
export function useListSpace(
  container: RefObject<HTMLElement | null>,
  enabled: boolean,
  { columnWidths, hiddenColumns, thumbSize, trayWidth, showTray }: ListSpace
) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = container.current;
    if (!enabled || !el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [container, enabled]);

  return useMemo(
    () => fitListSpace(enabled ? width : 0, {
      columnWidths, hiddenColumns, thumbSize, trayWidth, showTray,
    }),
    [enabled, width, columnWidths, hiddenColumns, thumbSize, trayWidth, showTray]
  );
}
