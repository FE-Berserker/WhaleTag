/**
 * Layout box of the knowledge series inside the canvas, in CSS pixels.
 *
 * ECharts' `view` coordinate system stretches the bounding rect of whatever
 * x/y the series items carry onto this box — per axis, so a graph whose
 * bounding rect is taller than the box comes out squashed, and the zoom that
 * looked right on the force layout means something else in x than in y once
 * the coordinates are written back as fixed items. Two invisible anchor items
 * at opposite corners pin the bounding rect to the layout box itself: the
 * transform is then the identity and a data coordinate is a canvas pixel at
 * zoom 1, before and after a layout is frozen.
 */
export type KnowledgeGraphLayoutBox = { left: number; right: number; top: number; bottom: number };

export function knowledgeGraphViewBox(layoutMode: 'narrow' | 'compact' | 'wide' = 'wide'): KnowledgeGraphLayoutBox {
  return layoutMode === 'narrow'
    ? { left: 12, right: 12, top: 12, bottom: 64 }
    : { left: 30, right: 40, top: 24, bottom: 64 };
}

export interface KnowledgeGraphViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function knowledgeGraphViewRect(width: number, height: number, box: KnowledgeGraphLayoutBox = knowledgeGraphViewBox()): KnowledgeGraphViewRect {
  return {
    x: box.left,
    y: box.top,
    width: Math.max(1, width - box.left - box.right),
    height: Math.max(1, height - box.top - box.bottom),
  };
}

export interface KnowledgeGraphPosition {
  x: number;
  y: number;
}

/**
 * Fixed positions from the layout worker come in a unit of their own. Scale
 * them uniformly into `rect` so that, like every other fixed layout here,
 * a coordinate is a canvas pixel at zoom 1 and the anchors keep the
 * coordinate system pinned. Positions with a non-finite coordinate are
 * returned unchanged: the chart skips such items wherever they are.
 */
export function fitKnowledgeGraphPositionsToRect<T extends KnowledgeGraphPosition>(
  positions: Readonly<Record<string, T>>,
  rect: KnowledgeGraphViewRect,
): Record<string, KnowledgeGraphPosition> {
  const ids = Object.keys(positions);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const id of ids) {
    const position = positions[id];
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return { ...positions };
    minX = Math.min(minX, position.x);
    maxX = Math.max(maxX, position.x);
    minY = Math.min(minY, position.y);
    maxY = Math.max(maxY, position.y);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const scaleX = spanX > 0 ? rect.width / spanX : Infinity;
  const scaleY = spanY > 0 ? rect.height / spanY : Infinity;
  // All positions on one point: nothing to scale, only to centre.
  const scale = Math.min(scaleX, scaleY);
  const factor = Number.isFinite(scale) ? scale : 1;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const targetX = rect.x + rect.width / 2;
  const targetY = rect.y + rect.height / 2;
  const result: Record<string, KnowledgeGraphPosition> = {};
  for (const id of ids) {
    const position = positions[id];
    result[id] = {
      x: (position.x - centerX) * factor + targetX,
      y: (position.y - centerY) * factor + targetY,
    };
  }
  return result;
}

export const KNOWLEDGE_GRAPH_ANCHOR_PREFIX = 'knowledge-network:view-anchor:';

/**
 * An anchor carries the node fields too, so that the series data stays one
 * shape: nothing in the chart reads them, but readers of the option can.
 */
export type KnowledgeGraphAnchorItem = Record<string, unknown> & {
  id: string;
  x: number;
  y: number;
  name: '';
  kind: 'anchor';
  count: 0;
  symbol: 'circle';
  symbolSize: 0;
};

export function isKnowledgeGraphAnchor(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(KNOWLEDGE_GRAPH_ANCHOR_PREFIX);
}

/**
 * The two items that hold the coordinate system's bounding rect at `rect`.
 * They draw nothing, take no pointer events and have no edges.
 */
export function knowledgeGraphAnchorItemsInRect(rect: KnowledgeGraphViewRect): KnowledgeGraphAnchorItem[] {
  const invisible = {
    name: '',
    kind: 'anchor',
    count: 0,
    symbol: 'circle',
    symbolSize: 0,
    silent: true,
    draggable: false,
    fixed: true,
    label: { show: false },
    itemStyle: { opacity: 0 },
    emphasis: { disabled: true },
    tooltip: { show: false },
  } as const;
  return [
    { ...invisible, id: `${KNOWLEDGE_GRAPH_ANCHOR_PREFIX}min`, x: rect.x, y: rect.y },
    { ...invisible, id: `${KNOWLEDGE_GRAPH_ANCHOR_PREFIX}max`, x: rect.x + rect.width, y: rect.y + rect.height },
  ];
}

/**
 * Anchors for a canvas of `width` × `height`. Nothing is returned for a
 * sizeless canvas: the chart then falls back to ECharts' own bounding rect,
 * which is what a force layout without any x/y gets anyway.
 */
export function knowledgeGraphAnchorItems(width: number, height: number, layoutMode: 'narrow' | 'compact' | 'wide' = 'wide'): KnowledgeGraphAnchorItem[] {
  if (!(width > 0) || !(height > 0)) return [];
  return knowledgeGraphAnchorItemsInRect(knowledgeGraphViewRect(width, height, knowledgeGraphViewBox(layoutMode)));
}
