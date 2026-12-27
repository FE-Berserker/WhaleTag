import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fitKnowledgeGraphPositionsToRect, knowledgeGraphAnchorItems, knowledgeGraphViewRect } from './graphViewBox';

describe('knowledge graph view box', () => {
  const rect = knowledgeGraphViewRect(800, 600);

  it('fits worker coordinates into the layout box with one scale for both axes', () => {
    assert.deepEqual(rect, { x: 30, y: 24, width: 730, height: 512 });
    const fitted = fitKnowledgeGraphPositionsToRect(
      { a: { x: -4000, y: -1000 }, b: { x: 4000, y: 1000 }, c: { x: 0, y: 0 } },
      rect,
    );
    const factor = 730 / 8000;
    assert.equal(fitted.a.x, 30, 'the widest span fills the box');
    assert.equal(fitted.b.x, 760);
    assert.ok(Math.abs(fitted.b.y - fitted.a.y - 2000 * factor) < 1e-9, 'the other axis shrinks by the same factor');
    assert.ok(Math.abs(fitted.c.x - 395) < 1e-9 && Math.abs(fitted.c.y - 280) < 1e-9, 'centred on the box');
  });

  it('centres a layout without extent and returns one with a non-finite coordinate as a copy', () => {
    assert.deepEqual(fitKnowledgeGraphPositionsToRect({ a: { x: 50, y: -50 } }, rect), { a: { x: 395, y: 280 } });
    assert.deepEqual(
      fitKnowledgeGraphPositionsToRect({ a: { x: 0, y: -10 }, b: { x: 0, y: 10 } }, rect),
      { a: { x: 395, y: 24 }, b: { x: 395, y: 536 } },
      'a single axis of extent still fills the box',
    );
    const broken = { a: { x: 0, y: 0 }, b: { x: Number.NaN, y: 1 } };
    const untouched = fitKnowledgeGraphPositionsToRect(broken, rect);
    assert.deepEqual(untouched, broken);
    assert.notEqual(untouched, broken, 'a copy, so the worker result is never mutated');
    assert.deepEqual(fitKnowledgeGraphPositionsToRect({}, rect), {});
  });

  it('anchors the layout box of a sized canvas, and nothing without one', () => {
    assert.deepEqual(knowledgeGraphAnchorItems(800, 600).map((anchor) => [anchor.x, anchor.y]), [[30, 24], [760, 536]]);
    assert.deepEqual(knowledgeGraphAnchorItems(0, 600), []);
  });
});
