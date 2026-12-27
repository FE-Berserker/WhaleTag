import type { GraphFitPoint, KnowledgeGraphViewport } from './graphFit';
import { knowledgeGraphNodeRadius, type KnowledgeGraphRelaxNode } from './graphRelax';
import {
  isKnowledgeGraphAnchor,
  knowledgeGraphAnchorItemsInRect,
  knowledgeGraphViewBox,
  knowledgeGraphViewRect,
  type KnowledgeGraphAnchorItem,
  type KnowledgeGraphLayoutBox,
} from './graphViewBox';
import type { KnowledgeLayoutPositions } from './layoutWorkerProtocol';

export interface KnowledgeGraphChart {
  getWidth: () => number;
  getHeight: () => number;
  getOption: () => unknown;
  convertToPixel: (finder: { seriesIndex: number }, value: [number, number]) => unknown;
  setOption: (
    option: {
      series: Array<{
        id: string;
        layout?: 'none';
        center: [number, number];
        zoom: number;
        data?: Array<Record<string, unknown> & { fixed?: true; x?: number; y?: number }>;
      }>;
    },
    opts: { lazyUpdate: boolean }
  ) => void;
}

export interface KnowledgeGraphViewportOptions {
  /**
   * Pin every node at its current position in the same update. Defaults to
   * true; an unpinned update only moves the viewport and lets a force layout
   * that is still settling keep moving.
   */
  pin?: boolean;
}

interface GraphCoordinateSystem {
  getCenter: () => number[];
  getZoom: () => number;
  pointToData: (point: [number, number]) => number[];
}

interface GraphSeriesData {
  count: () => number;
  getId: (index: number) => string | number;
  getItemLayout: (index: number) => unknown;
}

interface GraphSeriesModel {
  coordinateSystem?: GraphCoordinateSystem;
  getData: () => GraphSeriesData;
}

function graphSeries(chart: KnowledgeGraphChart): GraphSeriesModel | null {
  const internal = chart as unknown as {
    getModel?: () => { getSeriesByIndex?: (index: number) => GraphSeriesModel | undefined } | undefined;
  };
  // echarts-for-react mounts a temporary, option-less instance first; it has no model yet.
  return internal.getModel?.()?.getSeriesByIndex?.(0) ?? null;
}

export function readKnowledgeGraphViewport(chart: KnowledgeGraphChart): KnowledgeGraphViewport | null {
  const coordinateSystem = graphSeries(chart)?.coordinateSystem;
  if (!coordinateSystem) return null;
  const center = coordinateSystem.getCenter();
  const zoom = coordinateSystem.getZoom();
  if (!Number.isFinite(center[0]) || !Number.isFinite(center[1]) || !Number.isFinite(zoom) || zoom <= 0) return null;
  return { center: [center[0], center[1]], zoom };
}

export function knowledgeGraphCenterAtViewport(chart: KnowledgeGraphChart): [number, number] | null {
  const coordinateSystem = graphSeries(chart)?.coordinateSystem;
  if (!coordinateSystem) return null;
  const center = coordinateSystem.pointToData([chart.getWidth() / 2, chart.getHeight() / 2]);
  return Number.isFinite(center[0]) && Number.isFinite(center[1]) ? [center[0], center[1]] : null;
}

export function readKnowledgeGraphLayoutPoints(
  chart: KnowledgeGraphChart
): Array<GraphFitPoint & { id: string }> {
  const series = graphSeries(chart);
  let data: GraphSeriesData | null = null;
  if (series) {
    try {
      data = series.getData();
    } catch {
      // The chart also reports `finished` from inside its own resize pass,
      // where the series' pipeline is not built yet and its data cannot be
      // read. Nothing is settled from such a state: the caller tries again
      // at the next `finished`.
      data = null;
    }
  }
  if (!data) return [];
  const points: Array<GraphFitPoint & { id: string }> = [];
  for (let index = 0; index < data.count(); index += 1) {
    // Anchors hold the coordinate system's bounding rect; they are not nodes.
    if (isKnowledgeGraphAnchor(data.getId(index))) continue;
    const layout: unknown = data.getItemLayout(index);
    if (!Array.isArray(layout) || !Number.isFinite(layout[0]) || !Number.isFinite(layout[1])) continue;
    const pixel: unknown = chart.convertToPixel({ seriesIndex: 0 }, [layout[0], layout[1]]);
    if (!Array.isArray(pixel) || !Number.isFinite(pixel[0]) || !Number.isFinite(pixel[1])) continue;
    points.push({
      id: String(data.getId(index)),
      data: [layout[0], layout[1]],
      pixel: { x: pixel[0], y: pixel[1] },
    });
  }
  return points;
}

type SeriesItem = Record<string, unknown>;

interface SeriesEntry {
  id?: unknown;
  data?: unknown;
  layout?: unknown;
  left?: unknown;
  right?: unknown;
  top?: unknown;
  bottom?: unknown;
}

/** The option entry of the knowledge series as ECharts currently holds it. */
function seriesEntry(chart: KnowledgeGraphChart): SeriesEntry | undefined {
  const option = chart.getOption() as { series?: unknown } | null | undefined;
  const series: unknown = option?.series;
  if (!Array.isArray(series)) return undefined;
  const items = series.filter((item): item is SeriesEntry => typeof item === 'object' && item !== null);
  return items.find((item) => item.id === 'knowledge-network') ?? items[0];
}

/**
 * True while the series still lays itself out (a force simulation that only
 * ends once the chart goes quiet) and false for one with fixed coordinates.
 * False for a chart that has not rendered its series yet.
 */
export function isKnowledgeGraphLayoutAnimated(chart: KnowledgeGraphChart): boolean {
  const layout = seriesEntry(chart)?.layout;
  return layout !== undefined && layout !== 'none';
}

/** Every option item of the knowledge series, anchors included. */
function seriesItems(chart: KnowledgeGraphChart): SeriesItem[] | undefined {
  const data = seriesEntry(chart)?.data;
  return Array.isArray(data) ? data : undefined;
}

/** The series' layout box: the series' own numbers, else the default box. */
function seriesBoxLayout(chart: KnowledgeGraphChart): KnowledgeGraphLayoutBox {
  const entry = seriesEntry(chart);
  const fallback = knowledgeGraphViewBox();
  const side = (value: unknown, dflt: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : dflt);
  return {
    left: side(entry?.left, fallback.left),
    right: side(entry?.right, fallback.right),
    top: side(entry?.top, fallback.top),
    bottom: side(entry?.bottom, fallback.bottom),
  };
}

function pinnedSeriesData(chart: KnowledgeGraphChart): Array<SeriesItem & { fixed: true }> | undefined {
  const items = seriesItems(chart);
  if (!items) return undefined;
  const data: Array<Record<string, unknown> & { fixed: true }> = [];
  for (const item of items) {
    // A bare name or value carries no per-node options to pin; pinning only
    // the remaining nodes would leave the graph half fixed.
    if (item === null || typeof item !== 'object') return undefined;
    data.push({ ...item, fixed: true });
  }
  return data;
}

/** Current data coordinates of exactly `nodeIds`, or null when one is missing. */
export function readKnowledgeGraphPositions(
  chart: KnowledgeGraphChart,
  nodeIds: readonly string[]
): KnowledgeLayoutPositions | null {
  const points = readKnowledgeGraphLayoutPoints(chart);
  if (points.length !== nodeIds.length) return null;
  const positions: Record<string, { x: number; y: number }> = {};
  for (const point of points) positions[point.id] = { x: point.data[0], y: point.data[1] };
  for (const id of nodeIds) {
    if (!positions[id]) return null;
  }
  return positions;
}

/**
 * Every node with its live position, its marker's on-screen size and whether
 * its name is drawn, or null when the chart cannot be read consistently: a
 * node without a layout or pixel, or an item order that no longer matches the
 * series data.
 */
export function readKnowledgeGraphRelaxNodes(chart: KnowledgeGraphChart): KnowledgeGraphRelaxNode[] | null {
  const items = seriesItems(chart)?.filter((item) => !item || !isKnowledgeGraphAnchor(item.id));
  if (!items) return null;
  const points = readKnowledgeGraphLayoutPoints(chart);
  if (points.length !== items.length) return null;
  const nodes: KnowledgeGraphRelaxNode[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const point = points[index];
    if (!item || !point || point.id !== String(item.id)) return null;
    const label = item.label as { show?: unknown } | undefined;
    nodes.push({
      id: point.id,
      pixel: point.pixel,
      radius: knowledgeGraphNodeRadius(item.symbolSize as number | [number, number] | undefined),
      labeled: label?.show === true,
    });
  }
  return nodes;
}

/**
 * Hand the series its own items back at the given coordinates with the force
 * layout switched off, and apply the viewport in the same update.
 *
 * `layout: 'none'` is what ends the simulation: ECharts re-creates the force
 * instance on every render of a 'force' series and restarts its friction
 * schedule, so pinning alone leaves the layout running underneath, while the
 * 'none' task simply places every node at the x/y of its item. The items are
 * echoed for the reasons in `setKnowledgeGraphViewport`; x/y are the only
 * fields replaced.
 *
 * Writing x/y also changes what the coordinates mean: ECharts derives the
 * coordinate system's bounding rect from them and stretches it onto the
 * layout box per axis (see `graphViewBox`). Two anchor items at the box
 * corners keep that rect fixed, so the positions read a moment ago and the
 * viewport computed from them still describe the same pixels.
 *
 * Returns false, without touching the chart, when the node items do not match
 * `positions` one to one.
 */
export function setKnowledgeGraphLayout(
  chart: KnowledgeGraphChart,
  positions: ReadonlyMap<string, [number, number]>,
  viewport: KnowledgeGraphViewport
): boolean {
  const items = seriesItems(chart)?.filter((item) => !item || !isKnowledgeGraphAnchor(item.id));
  if (!items || items.length !== positions.size) return false;
  const data: Array<SeriesItem & { x: number; y: number }> = [];
  for (const item of items) {
    const point = item && positions.get(String(item.id));
    if (!point) return false;
    data.push({ ...item, x: point[0], y: point[1] });
  }
  const anchors: KnowledgeGraphAnchorItem[] = knowledgeGraphAnchorItemsInRect(
    knowledgeGraphViewRect(chart.getWidth(), chart.getHeight(), seriesBoxLayout(chart))
  );
  chart.setOption({
    series: [{
      id: 'knowledge-network',
      layout: 'none',
      center: viewport.center,
      zoom: viewport.zoom,
      data: [...data, ...anchors],
    }],
  }, { lazyUpdate: false });
  return true;
}

export function setKnowledgeGraphViewport(
  chart: KnowledgeGraphChart,
  viewport: KnowledgeGraphViewport,
  options: KnowledgeGraphViewportOptions = {}
): KnowledgeGraphViewport {
  // graphRoam has update:'none': dispatching it alone changes the model but
  // does not repaint GraphView. setOption performs the real render as well.
  //
  // That render also re-runs the force layout, and ECharts restarts its
  // friction schedule on every run, so an unpinned graph keeps drifting after
  // the viewport was fitted to the coordinates it had before. Pinning hands
  // the series its own option items back with fixed set: the viewport then
  // applies to exactly the positions it was calculated from, and later zooms
  // or saved views do not reshuffle the graph either. The items are echoed
  // rather than rebuilt because setOption replaces data wholesale (names,
  // symbols and the entry fields would be lost) and because ECharts derives
  // the coordinate system's bounding rect, and with it the meaning of zoom,
  // from the x/y in those items. Nodes added afterwards start unpinned, and a
  // relayout (chart remount) clears every pin.
  const data = options.pin === false ? undefined : pinnedSeriesData(chart);
  chart.setOption({
    series: [{
      id: 'knowledge-network',
      center: viewport.center,
      zoom: viewport.zoom,
      ...(data ? { data } : {}),
    }],
  }, { lazyUpdate: false });
  return readKnowledgeGraphViewport(chart) ?? viewport;
}
