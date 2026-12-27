import { KNOWLEDGE_GRAPH_MAX_ZOOM, KNOWLEDGE_GRAPH_MIN_ZOOM } from './graphFit';

/**
 * Room a node's name needs next to its marker, at full capacity. Labels point
 * to one side only, so this is an allowance rather than the text width: it keeps
 * neighbours far enough apart for a couple of characters and lets
 * `labelLayout.hideOverlap` settle the rest.
 */
export const KNOWLEDGE_GRAPH_LABEL_ALLOWANCE = 24;

export interface KnowledgeGraphRelaxNode {
  id: string;
  /** Where the marker is on the canvas right now, in CSS pixels. */
  pixel: { x: number; y: number };
  /** Half the marker's on-screen size in pixels; symbols keep it at every zoom. */
  radius: number;
  /** The node's name is drawn next to the marker. */
  labeled: boolean;
}

export interface KnowledgeGraphRelaxOptions {
  /** Chart size in pixels. The fit leaves `padding` on every side of it. */
  width: number;
  height: number;
  /**
   * Zoom the pixels were read at. The fit may magnify them by at most
   * `KNOWLEDGE_GRAPH_MAX_ZOOM / zoom`, the same ceiling the viewport zoom has.
   */
  zoom?: number;
  /**
   * Scale and centre the result to fill the chart minus `padding` — the
   * default. `false` keeps every node where it is on screen, for a viewport
   * the user chose.
   */
  fitToView?: boolean;
  padding?: number;
  /** Relative clearance kept between two footprints. */
  margin?: number;
  rounds?: number;
  steps?: number;
}

// Defaults tuned on an 80-tag / 140-edge co-occurrence graph (2026-12): a
// settled force layout whose core had most markers stacked.
const RELAX_ROUNDS = 2;
const RELAX_STEPS = 60;
const RELAX_MARGIN = 1.1;
const OVERLAP_PUSH = 0.45;
const POSITION_SPRING = 0.04;
const BOUNDARY_PUSH = 0.3;
/**
 * Closing passes that move every overlapping pair apart by the full overlap,
 * with nothing pulling them back: the soft rounds above end in a balance
 * between the push and the spring, which still leaves markers touching a
 * little; these remove what is left of that, as far as the area allows.
 */
const SEPARATION_STEPS = 24;
/** Share of one node's available box a soft boundary may leave it. */
const PACKING_DENSITY = 0.8;
/** Area of one node in a hexagonal packing, as a multiple of its footprint squared. */
const HEX_CELL_FACTOR = 4 * 0.866;

export function knowledgeGraphNodeRadius(symbolSize: number | readonly [number, number] | undefined): number {
  const widest = typeof symbolSize === 'number' ? symbolSize : symbolSize ? Math.max(symbolSize[0], symbolSize[1]) : 0;
  return Number.isFinite(widest) && widest > 0 ? widest / 2 : 0;
}

/**
 * Spread the overlapping markers of a settled force layout without changing
 * its shape, and return where every marker ends up on the canvas.
 *
 * ECharts keeps graph symbols at a fixed pixel size while the view roams, and
 * an auto-fit expressed as zoom scales the bounding box but not the markers.
 * Both together make the on-screen result scale invariant: pushing nodes apart
 * in data units only zooms the fit out. So the fit is not a zoom at all: the
 * current pixels are scaled to fill the chart minus `padding`, every pair
 * closer than its footprints is pushed apart, and each node is tied to where
 * the force layout put it so clusters and outliers keep their place. A soft
 * boundary keeps the result inside that area.
 *
 * A footprint is the marker plus the label allowance. The allowance shrinks
 * first when the names cannot all fit in the area at any zoom (a few dozen
 * named tags in a narrow panel); the markers only when they alone cannot, so a
 * dense graph gets markers that touch a little everywhere instead of piling up
 * in one place.
 *
 * Returns the canvas coordinate of every node, keyed by id. With the view
 * anchors in place (see `graphViewBox`) a canvas coordinate is the data
 * coordinate of a view centred on the layout box at zoom 1, which is the view
 * `setKnowledgeGraphLayout` applies along with them.
 */
export function relaxKnowledgeGraphLayout(
  nodes: readonly KnowledgeGraphRelaxNode[],
  options: KnowledgeGraphRelaxOptions
): Map<string, [number, number]> {
  const relaxed = new Map<string, [number, number]>();
  if (nodes.length === 0) return relaxed;
  const {
    width,
    height,
    zoom = 1,
    fitToView = true,
    padding = 120,
    rounds = RELAX_ROUNDS,
    steps = RELAX_STEPS,
    margin = RELAX_MARGIN,
  } = options;
  const count = nodes.length;
  if (count < 2 || !(width > 0) || !(height > 0)) {
    // A single node is centred by the caller's view, nothing to spread.
    for (const node of nodes) relaxed.set(node.id, [node.pixel.x, node.pixel.y]);
    return relaxed;
  }

  const availableWidth = Math.max(1, width - padding * 2);
  const availableHeight = Math.max(1, height - padding * 2);
  // The box the spread works in: the fitted area for the fit, the whole
  // canvas for a kept viewport, both counted from their own top-left corner.
  const boxWidth = fitToView ? availableWidth : width;
  const boxHeight = fitToView ? availableHeight : height;
  const boxOffsetX = fitToView ? padding : 0;
  const boxOffsetY = fitToView ? padding : 0;
  const middleX = boxWidth / 2;
  const middleY = boxHeight / 2;
  const safeZoom = zoom > 0 ? zoom : 1;
  const markers = nodes.map((node) => (Number.isFinite(node.radius) && node.radius > 0 ? node.radius : 0) * margin);
  const meanMarker = markers.reduce((sum, value) => sum + value, 0) / count;
  const labeledShare = nodes.filter((node) => node.labeled).length / count;
  // Mean footprint a hexagonal packing of `count` nodes may occupy.
  const meanFootprint = Math.sqrt((boxWidth * boxHeight * PACKING_DENSITY) / (count * HEX_CELL_FACTOR));
  const markerScale = meanMarker > 0 ? Math.min(1, meanFootprint / meanMarker) : 1;
  const fullAllowance = KNOWLEDGE_GRAPH_LABEL_ALLOWANCE * margin;
  const allowanceScale = labeledShare > 0
    ? Math.max(0, Math.min(1, (meanFootprint / markerScale - meanMarker) / (fullAllowance * labeledShare)))
    : 0;
  const footprints = nodes.map((_, index) => (markers[index] + (nodes[index].labeled ? fullAllowance * allowanceScale : 0)) * markerScale);

  // Where every node starts, in the box it has to fit into: scaled and
  // centred for the fit, untouched for a kept viewport.
  const origin = nodes.map((node) => [node.pixel.x, node.pixel.y] as [number, number]);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of origin) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  // Filling the box may magnify a small graph, but no more than the user
  // could zoom in.
  const fit = fitToView
    ? Math.min(
      KNOWLEDGE_GRAPH_MAX_ZOOM / Math.max(KNOWLEDGE_GRAPH_MIN_ZOOM, safeZoom),
      Math.min(availableWidth / Math.max(1, maxX - minX), availableHeight / Math.max(1, maxY - minY))
    )
    : 1;
  const originCenterX = (minX + maxX) / 2;
  const originCenterY = (minY + maxY) / 2;
  const anchors = fitToView
    ? origin.map(([x, y]) => [(x - originCenterX) * fit + middleX, (y - originCenterY) * fit + middleY] as [number, number])
    : origin.map(([x, y]) => [x - boxOffsetX, y - boxOffsetY] as [number, number]);
  const current = anchors.map((point) => [point[0], point[1]] as [number, number]);
  const forces = current.map(() => [0, 0] as [number, number]);

  for (let round = 0; round < rounds; round += 1) {
    relaxSteps(current, anchors, forces, footprints, steps, POSITION_SPRING, boxWidth, boxHeight);
  }
  relaxSteps(current, anchors, forces, footprints, SEPARATION_STEPS, 0, boxWidth, boxHeight);

  // The spread is not symmetric around the anchors; centre what it became.
  minX = Infinity;
  maxX = -Infinity;
  minY = Infinity;
  maxY = -Infinity;
  for (const [x, y] of current) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const shiftX = fitToView ? middleX - (minX + maxX) / 2 : 0;
  const shiftY = fitToView ? middleY - (minY + maxY) / 2 : 0;
  for (let i = 0; i < count; i += 1) {
    relaxed.set(nodes[i].id, [current[i][0] + shiftX + boxOffsetX, current[i][1] + shiftY + boxOffsetY]);
  }
  return relaxed;
}

/**
 * Run the spread dynamics in place. `spring` ties every node to its anchor
 * (the fitted position); the push apart depends only on the overlap, so with
 * no spring every step removes a fixed share of the overlap that is left.
 */
function relaxSteps(
  current: [number, number][],
  anchors: [number, number][],
  forces: [number, number][],
  footprints: number[],
  steps: number,
  spring: number,
  boxWidth: number,
  boxHeight: number
): void {
  const count = current.length;
  for (let step = 0; step < steps; step += 1) {
    for (const force of forces) {
      force[0] = 0;
      force[1] = 0;
    }
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        let dx = current[j][0] - current[i][0];
        let dy = current[j][1] - current[i][1];
        const distance2 = dx * dx + dy * dy;
        const minimum = footprints[i] + footprints[j];
        if (distance2 >= minimum * minimum) continue;
        let distance = Math.sqrt(distance2);
        if (distance < 1e-3) {
          // Perfectly stacked nodes have no direction to separate along; a
          // deterministic one keeps the result reproducible.
          const hash = ((i + 1) * 2654435761 ^ (j + 1) * 40503) >>> 0;
          dx = Math.cos((hash % 360) * Math.PI / 180);
          dy = Math.sin((hash % 360) * Math.PI / 180);
          distance = 1;
        }
        const move = (minimum - distance) * OVERLAP_PUSH / 2;
        const ux = dx / distance;
        const uy = dy / distance;
        forces[i][0] -= ux * move;
        forces[i][1] -= uy * move;
        forces[j][0] += ux * move;
        forces[j][1] += uy * move;
      }
    }
    for (let i = 0; i < count; i += 1) {
      const reach = footprints[i];
      let x = current[i][0] + (anchors[i][0] - current[i][0]) * spring + forces[i][0];
      let y = current[i][1] + (anchors[i][1] - current[i][1]) * spring + forces[i][1];
      if (x < reach) x += (reach - x) * BOUNDARY_PUSH;
      else if (x > boxWidth - reach) x -= (x - (boxWidth - reach)) * BOUNDARY_PUSH;
      if (y < reach) y += (reach - y) * BOUNDARY_PUSH;
      else if (y > boxHeight - reach) y -= (y - (boxHeight - reach)) * BOUNDARY_PUSH;
      current[i][0] = x;
      current[i][1] = y;
    }
  }
}
