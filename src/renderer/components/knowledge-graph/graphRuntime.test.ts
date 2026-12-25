import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  type KnowledgeGraphChart,
  knowledgeGraphCenterAtViewport,
  readKnowledgeGraphLayoutPoints,
  readKnowledgeGraphViewport,
  setKnowledgeGraphViewport,
} from './graphRuntime';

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
});
