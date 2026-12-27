import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  type KnowledgeGraphChart,
  isKnowledgeGraphLayoutAnimated,
  knowledgeGraphCenterAtViewport,
  readKnowledgeGraphPositions,
  readKnowledgeGraphRelaxNodes,
  readKnowledgeGraphLayoutPoints,
  readKnowledgeGraphViewport,
  setKnowledgeGraphLayout,
  setKnowledgeGraphViewport,
} from './graphRuntime';
import { knowledgeGraphAnchorItems } from './graphViewBox';

function fakeChart(optionData: unknown[] | undefined = [{ id: 'tag:0' }, { id: 'tag:1' }]) {
  const coordinateSystem = {
    center: [20, 30],
    zoom: 1.5,
    getCenter() { return this.center; },
    getZoom() { return this.zoom; },
    pointToData(point: [number, number]) { return [point[0] / 2, point[1] / 2]; },
  };
  const calls: Array<Record<string, unknown>> = [];
  type Call = { series: Array<{ center: [number, number]; zoom: number; data?: unknown[] }> };
  const chart = {
    getWidth: () => 400,
    getHeight: () => 200,
    getModel: () => ({
      getSeriesByIndex: () => ({
        coordinateSystem,
        getData: () => ({
          count: () => 2,
          getId: (index: number) => `tag:${index}`,
          getItemLayout: (index: number) => index === 0 ? [10, 20] : [30, 40],
        }),
      }),
    }),
    getOption: () => ({ series: [{ id: 'knowledge-network', data: optionData }] }),
    convertToPixel: (_finder: unknown, point: [number, number]) => [point[0] * 2, point[1] * 2],
    setOption: (option: Call) => {
      calls.push(option);
      coordinateSystem.center = option.series[0].center;
      coordinateSystem.zoom = option.series[0].zoom;
    },
  };
  return { chart: chart as unknown as KnowledgeGraphChart, calls: calls as Call[] };
}

describe('knowledge graph ECharts runtime adapter', () => {
  it('reads layouts from graph data rather than the coordinate-free option clone', () => {
    const { chart } = fakeChart();
    assert.deepEqual(readKnowledgeGraphLayoutPoints(chart), [
      { id: 'tag:0', data: [10, 20], pixel: { x: 20, y: 40 } },
      { id: 'tag:1', data: [30, 40], pixel: { x: 60, y: 80 } },
    ]);
    assert.deepEqual(readKnowledgeGraphViewport(chart), { center: [20, 30], zoom: 1.5 });
    assert.deepEqual(knowledgeGraphCenterAtViewport(chart), [100, 50]);
  });

  it('uses setOption so programmatic zoom and fit request a real GraphView render', () => {
    const items = [{ id: 'tag:0', name: 'x', symbolSize: 20, kind: 'tag' }, { id: 'tag:1', name: 'y' }];
    const { chart, calls } = fakeChart(items);
    assert.deepEqual(setKnowledgeGraphViewport(chart, { center: [5, 6], zoom: 2 }), {
      center: [5, 6],
      zoom: 2,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      series: [{
        id: 'knowledge-network',
        center: [5, 6],
        zoom: 2,
        // The render re-runs ECharts' force layout with a fresh friction
        // schedule. setOption replaces data wholesale, so the series gets its
        // own items back with fixed set rather than a reduced id/x/y list.
        data: [
          { id: 'tag:0', name: 'x', symbolSize: 20, kind: 'tag', fixed: true },
          { id: 'tag:1', name: 'y', fixed: true },
        ],
      }],
    });
    assert.deepEqual(items[0], { id: 'tag:0', name: 'x', symbolSize: 20, kind: 'tag' }, 'input items are not mutated');
  });

  it('leaves the force layout free when a fit is not pinned or cannot be', () => {
    const unpinned = fakeChart();
    setKnowledgeGraphViewport(unpinned.chart, { center: [5, 6], zoom: 2 }, { pin: false });
    assert.deepEqual(unpinned.calls[0].series[0].data, undefined);

    const bare = fakeChart([{ id: 'tag:0' }, 'bare name']);
    setKnowledgeGraphViewport(bare.chart, { center: [5, 6], zoom: 2 });
    assert.deepEqual(bare.calls[0].series[0].data, undefined, 'a non-object item disables pinning');
  });

  it('echoes option x/y untouched because they define the coordinate system rect', () => {
    // ECharts derives the coordinate system's bounding rect, and with it the
    // meaning of zoom, from the x/y in the option items, not from the force
    // layout positions. Replacing them with the layout coordinates would
    // rescale the data space in the very update that applies the fit.
    const { chart, calls } = fakeChart([{ id: 'tag:0', x: 1, y: 2 }]);
    setKnowledgeGraphViewport(chart, { center: [5, 6], zoom: 2 });
    assert.deepEqual(calls[0].series[0].data, [{ id: 'tag:0', x: 1, y: 2, fixed: true }]);
  });

  it('reads the live coordinates of exactly the requested nodes', () => {
    const { chart } = fakeChart();
    assert.deepEqual(readKnowledgeGraphPositions(chart, ['tag:1', 'tag:0']), {
      'tag:0': { x: 10, y: 20 },
      'tag:1': { x: 30, y: 40 },
    });
    assert.equal(readKnowledgeGraphPositions(chart, ['tag:0', 'tag:x']), null, 'a missing node is not silently skipped');
    assert.equal(readKnowledgeGraphPositions(chart, ['tag:0']), null, 'nor is an extra one');
  });

  it('measures each footprint from the symbol and the visibility of its name', () => {
    const { chart } = fakeChart([
      { id: 'tag:0', symbolSize: 24, label: { show: true } },
      { id: 'tag:1', symbolSize: [22, 27], label: { show: false } },
    ]);
    assert.deepEqual(readKnowledgeGraphRelaxNodes(chart), [
      { id: 'tag:0', pixel: { x: 20, y: 40 }, radius: 12, labeled: true },
      { id: 'tag:1', pixel: { x: 60, y: 80 }, radius: 13.5, labeled: false },
    ]);
    const reordered = fakeChart([{ id: 'tag:1' }, { id: 'tag:0' }]);
    assert.equal(readKnowledgeGraphRelaxNodes(reordered.chart), null, 'item order must match the series data');
  });

  it('freezes the layout by switching the series to none at the given coordinates', () => {
    const items = [
      { id: 'tag:0', name: 'x', symbolSize: 20, kind: 'tag' },
      { id: 'tag:1', name: 'y', x: 7, y: 8 },
    ];
    const { chart, calls } = fakeChart(items);
    const viewport = { center: [5, 6] as [number, number], zoom: 2 };
    assert.equal(setKnowledgeGraphLayout(chart, new Map([['tag:0', [1, 2]], ['tag:1', [3, 4]]]), viewport), true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      series: [{
        id: 'knowledge-network',
        layout: 'none',
        center: [5, 6],
        zoom: 2,
        data: [
          { id: 'tag:0', name: 'x', symbolSize: 20, kind: 'tag', x: 1, y: 2 },
          { id: 'tag:1', name: 'y', x: 3, y: 4 },
          // Two invisible anchors hold the coordinate system at the layout
          // box of the 400×200 canvas, so the fixed coordinates mean the
          // same as the live ones did.
          ...knowledgeGraphAnchorItems(400, 200),
        ],
      }],
    });
    assert.deepEqual(items[1], { id: 'tag:1', name: 'y', x: 7, y: 8 }, 'input items are not mutated');
    assert.deepEqual(
      knowledgeGraphAnchorItems(400, 200).map((anchor) => [anchor.id, anchor.x, anchor.y]),
      [['knowledge-network:view-anchor:min', 30, 24], ['knowledge-network:view-anchor:max', 360, 136]]
    );
  });

  it('refuses to freeze a layout that does not match the chart node for node', () => {
    const partial = fakeChart();
    assert.equal(setKnowledgeGraphLayout(partial.chart, new Map([['tag:0', [1, 2]]]), { center: [5, 6], zoom: 2 }), false);
    assert.equal(partial.calls.length, 0, 'nothing is written');

    const foreign = fakeChart();
    assert.equal(
      setKnowledgeGraphLayout(foreign.chart, new Map([['tag:0', [1, 2]], ['tag:9', [3, 4]]]), { center: [5, 6], zoom: 2 }),
      false
    );
    assert.equal(foreign.calls.length, 0);
  });

  it('reads nothing from the temporary instance echarts-for-react mounts first', () => {
    // Before the real chart exists the binding holds an option-less instance:
    // getModel() returns undefined and getOption() has no series.
    const temporary = {
      getWidth: () => 400,
      getHeight: () => 200,
      getModel: () => undefined,
      getOption: () => ({}),
      setOption: () => assert.fail('nothing is written to a chart without a model'),
    } as unknown as KnowledgeGraphChart;
    assert.equal(readKnowledgeGraphViewport(temporary), null);
    assert.deepEqual(readKnowledgeGraphLayoutPoints(temporary), []);
    assert.equal(readKnowledgeGraphPositions(temporary, ['tag:0']), null);
    assert.equal(
      setKnowledgeGraphLayout(temporary, new Map([['tag:0', [1, 2]]]), { center: [5, 6], zoom: 2 }),
      false
    );
    assert.equal(isKnowledgeGraphLayoutAnimated(temporary), false);
  });

  it('reads nothing while the chart is inside its own render pass', () => {
    // The chart reports `finished` from its resize pass as well, where the
    // series' pipeline is not built yet and its data cannot be read.
    const rendering = {
      getWidth: () => 400,
      getHeight: () => 200,
      getModel: () => ({
        getSeriesByIndex: () => ({ coordinateSystem: { getCenter: () => [20, 30], getZoom: () => 1.5 }, getData: () => { throw new TypeError("Cannot read properties of undefined (reading 'get')"); } }),
      }),
      getOption: () => ({ series: [{ id: 'knowledge-network', data: [{ id: 'tag:0' }] }] }),
      convertToPixel: () => assert.fail('a chart whose data cannot be read has no pixels to convert'),
    } as unknown as KnowledgeGraphChart;
    assert.deepEqual(readKnowledgeGraphLayoutPoints(rendering), []);
    assert.equal(readKnowledgeGraphPositions(rendering, ['tag:0']), null);
  });

  it('tells a running force layout from fixed coordinates', () => {
    const chartWithLayout = (layout: string) => (
      { getOption: () => ({ series: [{ id: 'knowledge-network', layout }] }) } as unknown as KnowledgeGraphChart
    );
    assert.equal(isKnowledgeGraphLayoutAnimated(chartWithLayout('force')), true);
    assert.equal(isKnowledgeGraphLayoutAnimated(chartWithLayout('none')), false);
  });
});
