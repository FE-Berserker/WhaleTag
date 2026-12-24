import type { GraphFitPoint, KnowledgeGraphViewport } from './graphFit';

export interface KnowledgeGraphChart {
  getWidth: () => number;
  getHeight: () => number;
  convertToPixel: (finder: { seriesIndex: number }, value: [number, number]) => unknown;
  setOption: (
    option: { series: Array<{ id: string; center: [number, number]; zoom: number }> },
    opts: { lazyUpdate: boolean }
  ) => void;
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

export function setKnowledgeGraphViewport(
  chart: KnowledgeGraphChart,
  viewport: KnowledgeGraphViewport
): KnowledgeGraphViewport {
  // graphRoam has update:'none': dispatching it alone changes the model but
  // does not repaint GraphView. setOption performs the real render as well.
  chart.setOption({
    series: [{ id: 'knowledge-network', center: viewport.center, zoom: viewport.zoom }],
  }, { lazyUpdate: false });
  return readKnowledgeGraphViewport(chart) ?? viewport;
}
