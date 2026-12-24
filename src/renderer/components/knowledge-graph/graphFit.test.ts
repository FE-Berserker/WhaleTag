import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateKnowledgeGraphFit } from './graphFit';

describe('knowledge graph viewport fit', () => {
  it('shrinks an overflowing layout and returns its absolute data-space center', () => {
    const fit = calculateKnowledgeGraphFit([
      { data: [0, 0], pixel: { x: -100, y: 0 } },
      { data: [10, 10], pixel: { x: 1100, y: 800 } },
    ], 1000, 800, 1, 40)!;
    assert.ok(fit.zoom < 1);
    assert.deepEqual(fit.center, [5, 5]);
  });

  it('centers one point without repeatedly increasing its zoom', () => {
    assert.deepEqual(
      calculateKnowledgeGraphFit([{ data: [5, 6], pixel: { x: 10, y: 20 } }], 200, 100),
      { center: [5, 6], zoom: 1 }
    );
  });

  it('reserves room for node labels and the bottom canvas hint by default', () => {
    const fit = calculateKnowledgeGraphFit([
      { data: [0, 0], pixel: { x: 0, y: 0 } },
      { data: [10, 10], pixel: { x: 1000, y: 800 } },
    ], 1000, 800, 1)!;
    assert.equal(fit.zoom, 0.7);
  });

  it('is stable when an already fitted graph is fitted again', () => {
    const first = calculateKnowledgeGraphFit([
      { data: [0, 0], pixel: { x: 100, y: 100 } },
      { data: [10, 10], pixel: { x: 300, y: 200 } },
    ], 1000, 800, 1, 40)!;
    const second = calculateKnowledgeGraphFit([
      { data: [0, 0], pixel: { x: 40, y: 40 } },
      { data: [10, 10], pixel: { x: 960, y: 760 } },
    ], 1000, 800, first.zoom, 40)!;
    assert.equal(second.zoom, first.zoom);
  });

  it('uses the same 0.3–3 clamp as scaleLimit and rejects empty graphs', () => {
    assert.equal(calculateKnowledgeGraphFit([], 100, 100), null);
    const small = calculateKnowledgeGraphFit([
      { data: [0, 0], pixel: { x: 0, y: 0 } },
      { data: [1, 0], pixel: { x: 10000, y: 0 } },
    ], 100, 100, 4)!;
    assert.equal(small.zoom, 0.3);
    const large = calculateKnowledgeGraphFit([
      { data: [0, 0], pixel: { x: 0, y: 0 } },
      { data: [1, 0], pixel: { x: 1, y: 0 } },
    ], 1000, 800, 1, 40)!;
    assert.equal(large.zoom, 3);
  });
});
