import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  type KnowledgeGraphChart,
  knowledgeGraphCenterAtViewport,
  readKnowledgeGraphLayoutPoints,
  readKnowledgeGraphViewport,
  setKnowledgeGraphViewport,
} from './graphRuntime';

function fakeChart() {
  const coordinateSystem = {
    center: [20, 30],
    zoom: 1.5,
    getCenter() { return this.center; },
    getZoom() { return this.zoom; },
    pointToData(point: [number, number]) { return [point[0] / 2, point[1] / 2]; },
  };
  const calls: Array<Record<string, unknown>> = [];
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
    getOption: () => ({ series: [{ data: [{ id: 'tag:0' }, { id: 'tag:1' }] }] }),
    convertToPixel: (_finder: unknown, point: [number, number]) => [point[0] * 2, point[1] * 2],
    setOption: (option: { series: Array<{ center: [number, number]; zoom: number }> }) => {
      calls.push(option);
      coordinateSystem.center = option.series[0].center;
      coordinateSystem.zoom = option.series[0].zoom;
    },
  };
  return { chart: chart as unknown as KnowledgeGraphChart, calls };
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
    const { chart, calls } = fakeChart();
    assert.deepEqual(setKnowledgeGraphViewport(chart, { center: [5, 6], zoom: 2 }), {
      center: [5, 6],
      zoom: 2,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { series: [{ id: 'knowledge-network', center: [5, 6], zoom: 2 }] });
  });
});
