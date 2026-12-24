export const KNOWLEDGE_GRAPH_MIN_ZOOM = 0.3;
export const KNOWLEDGE_GRAPH_MAX_ZOOM = 3;

export interface KnowledgeGraphViewport {
  center: [number, number];
  zoom: number;
}

export interface GraphFitPoint {
  data: [number, number];
  pixel: { x: number; y: number };
}

export function clampKnowledgeGraphZoom(current: number, factor: number): number {
  const safeCurrent = Number.isFinite(current) && current > 0 ? current : 1;
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  return Math.min(KNOWLEDGE_GRAPH_MAX_ZOOM, Math.max(KNOWLEDGE_GRAPH_MIN_ZOOM, safeCurrent * safeFactor));
}

export function calculateKnowledgeGraphFit(
  points: readonly GraphFitPoint[],
  width: number,
  height: number,
  currentZoom = 1,
  // Node radius + bottom label + the canvas hint need more than a center-only
  // margin. Otherwise a technically "in bounds" node still loses its label.
  padding = 120
): KnowledgeGraphViewport | null {
  if (points.length === 0 || width <= 0 || height <= 0 || currentZoom <= 0) return null;
  const xs = points.map((point) => point.pixel.x);
  const ys = points.map((point) => point.pixel.y);
  const dataXs = points.map((point) => point.data[0]);
  const dataYs = points.map((point) => point.data[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const availableWidth = Math.max(1, width - padding * 2);
  const availableHeight = Math.max(1, height - padding * 2);
  const targetZoom = points.length === 1
    ? Math.min(KNOWLEDGE_GRAPH_MAX_ZOOM, Math.max(KNOWLEDGE_GRAPH_MIN_ZOOM, currentZoom))
    : Math.min(KNOWLEDGE_GRAPH_MAX_ZOOM, Math.max(
      KNOWLEDGE_GRAPH_MIN_ZOOM,
      currentZoom * Math.min(availableWidth / spanX, availableHeight / spanY)
    ));
  return {
    center: [
      (Math.min(...dataXs) + Math.max(...dataXs)) / 2,
      (Math.min(...dataYs) + Math.max(...dataYs)) / 2,
    ],
    zoom: targetZoom,
  };
}
