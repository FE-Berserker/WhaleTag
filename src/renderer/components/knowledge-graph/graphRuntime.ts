import type { GraphFitPoint, KnowledgeGraphViewport } from './graphFit';

export interface KnowledgeGraphChart {
  getWidth: () => number;
  getHeight: () => number;
  getOption: () => unknown;
  convertToPixel: (finder: { seriesIndex: number }, value: [number, number]) => unknown;
  setOption: (
    option: {
      series: Array<{
        id: string;
        center: [number, number];
        zoom: number;
        data?: Array<Record<string, unknown> & { fixed: true }>;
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
    getModel?: () => { getSeriesByIndex?: (index: number) => GraphSeriesModel | undefined };
  };
  return internal.getModel?.().getSeriesByIndex?.(0) ?? null;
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
  const data = graphSeries(chart)?.getData();
  if (!data) return [];
  const points: Array<GraphFitPoint & { id: string }> = [];
  for (let index = 0; index < data.count(); index += 1) {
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

function pinnedSeriesData(
  chart: KnowledgeGraphChart
): Array<Record<string, unknown> & { fixed: true }> | undefined {
  const option = chart.getOption() as { series?: unknown } | null | undefined;
  const series: unknown = option?.series;
  if (!Array.isArray(series)) return undefined;
  const items = series.filter((item): item is { id?: unknown; data?: unknown } => typeof item === 'object' && item !== null);
  const current = items.find((item) => item.id === 'knowledge-network') ?? items[0];
  if (!Array.isArray(current?.data)) return undefined;
  const data: Array<Record<string, unknown> & { fixed: true }> = [];
  for (const item of current.data) {
    // A bare name or value carries no per-node options to pin; pinning only
    // the remaining nodes would leave the graph half fixed.
    if (item === null || typeof item !== 'object') return undefined;
    data.push({ ...item, fixed: true });
  }
  return data;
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
