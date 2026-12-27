import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  KNOWLEDGE_GRAPH_LABEL_ALLOWANCE,
  knowledgeGraphNodeRadius,
  relaxKnowledgeGraphLayout,
  type KnowledgeGraphRelaxNode,
} from './graphRelax';

const RADIUS = 15;

function pile(count: number, x = 600, y = 450, radius = RADIUS): KnowledgeGraphRelaxNode[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `n${index}`,
    pixel: { x: x + (index % 3) * 2, y: y + (index % 4) },
    radius,
    labeled: true,
  }));
}

function clearance(nodes: KnowledgeGraphRelaxNode[], positions: Map<string, [number, number]>): number {
  let worst = Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = positions.get(nodes[i].id);
      const b = positions.get(nodes[j].id);
      assert.ok(a && b, 'both nodes are placed');
      const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const minimum = (nodes[i].radius + nodes[j].radius + (nodes[i].labeled || nodes[j].labeled ? KNOWLEDGE_GRAPH_LABEL_ALLOWANCE : 0)) * 1.1;
      worst = Math.min(worst, distance / minimum);
    }
  }
  return worst;
}

/** A cold force layout: a connected core and isolates pushed far beyond the canvas. */
function coldLayout(count: number): KnowledgeGraphRelaxNode[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index * 2.399963) % (Math.PI * 2);
    const reach = index < 7 ? 60 : 900 + index * 11;
    return {
      id: `tag:${index}`,
      pixel: { x: 307 + Math.cos(angle) * reach, y: 357 + Math.sin(angle) * reach },
      radius: 8,
      labeled: index < 7,
    };
  });
}

describe('knowledgeGraphNodeRadius', () => {
  it('is half the widest side of the symbol', () => {
    assert.equal(knowledgeGraphNodeRadius(20), 10);
    assert.equal(knowledgeGraphNodeRadius([12, 30]), 15);
    assert.equal(knowledgeGraphNodeRadius(undefined), 0);
    assert.equal(knowledgeGraphNodeRadius([0, 0]), 0);
  });
});

describe('relaxKnowledgeGraphLayout', () => {
  it('returns the canvas coordinate of every node, keyed by id', () => {
    const positions = relaxKnowledgeGraphLayout(pile(12), { width: 1200, height: 900 });
    assert.equal(positions.size, 12);
    for (const [x, y] of positions.values()) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), 'finite pixel');
      // Inside the chart: the fit leaves the padding, the spread may use a
      // little of it but never reaches the edge.
      assert.ok(x > 0 && x < 1200 && y > 0 && y < 900, `(${x}, ${y}) inside the canvas`);
    }
  });

  it('has nothing to do for fewer than two nodes or a sizeless chart', () => {
    const single = pile(1, 300, 200);
    assert.deepEqual(relaxKnowledgeGraphLayout([], { width: 1200, height: 900 }), new Map());
    assert.deepEqual(relaxKnowledgeGraphLayout(single, { width: 1200, height: 900 }), new Map([['n0', [300, 200]]]));
    assert.deepEqual(relaxKnowledgeGraphLayout(pile(12), { width: 0, height: 900 }), new Map(pile(12).map((node) => [node.id, [node.pixel.x, node.pixel.y]])));
  });

  it('spreads stacked markers so that no two named footprints overlap', () => {
    const nodes = pile(12);
    const positions = relaxKnowledgeGraphLayout(nodes, { width: 1200, height: 900 });
    assert.ok(clearance(nodes, positions) >= 0.85, `clearance ${clearance(nodes, positions)}`);
    // And it is centred on the chart.
    const xs = [...positions.values()].map(([x]) => x);
    const ys = [...positions.values()].map(([, y]) => y);
    assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 600) < 1, 'centred horizontally');
    assert.ok(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - 450) < 1, 'centred vertically');
  });

  it('fits a cold layout whose isolates were pushed far beyond the canvas', () => {
    const nodes = coldLayout(80);
    const positions = relaxKnowledgeGraphLayout(nodes, { width: 615, height: 715 });
    assert.ok(clearance(nodes, positions) >= 0.85, `clearance ${clearance(nodes, positions)}`);
    for (const [x, y] of positions.values()) {
      assert.ok(x > 0 && x < 615 && y > 0 && y < 715, `(${x}, ${y}) inside the canvas`);
    }
  });

  it('keeps every node at its pixel for a viewport the user chose', () => {
    const nodes = pile(6, 400, 300);
    const positions = relaxKnowledgeGraphLayout(nodes, { width: 1200, height: 900, zoom: 0.5, fitToView: false });
    assert.ok(clearance(nodes, positions) >= 0.85, `clearance ${clearance(nodes, positions)}`);
    const cx = [...positions.values()].reduce((sum, [x]) => sum + x, 0) / nodes.length;
    const cy = [...positions.values()].reduce((sum, [, y]) => sum + y, 0) / nodes.length;
    assert.ok(Math.abs(cx - 401) < 2 && Math.abs(cy - 301) < 2, `still around (400, 300), not (${cx}, ${cy})`);
    // Nothing is scaled: a spread graph keeps its pixels.
    const spread: KnowledgeGraphRelaxNode[] = [
      { id: 'a', pixel: { x: 100, y: 100 }, radius: RADIUS, labeled: true },
      { id: 'b', pixel: { x: 1100, y: 800 }, radius: RADIUS, labeled: true },
    ];
    const kept = relaxKnowledgeGraphLayout(spread, { width: 1200, height: 900, zoom: 0.5, fitToView: false });
    assert.ok(Math.abs(kept.get('a')![0] - 100) < 0.5 && Math.abs(kept.get('a')![1] - 100) < 0.5);
    assert.ok(Math.abs(kept.get('b')![0] - 1100) < 0.5 && Math.abs(kept.get('b')![1] - 800) < 0.5);
  });

  it('lets outliers keep their bearing while the core spreads', () => {
    const nodes: KnowledgeGraphRelaxNode[] = [
      ...pile(8, 600, 450),
      { id: 'far-left', pixel: { x: 160, y: 450 }, radius: RADIUS, labeled: true },
      { id: 'far-top', pixel: { x: 600, y: 160 }, radius: RADIUS, labeled: true },
    ];
    const positions = relaxKnowledgeGraphLayout(nodes, { width: 1200, height: 900 });
    assert.ok(clearance(nodes, positions) >= 0.85, `clearance ${clearance(nodes, positions)}`);
    // The fit scales the whole graph uniformly to fill the chart: the two
    // outliers keep the direction they have from each other and scale out
    // with the graph, instead of being pulled towards the spread core.
    const before = Math.atan2(160 - 450, 600 - 160);
    const [leftX, leftY] = positions.get('far-left')!;
    const [topX, topY] = positions.get('far-top')!;
    const after = Math.atan2(topY - leftY, topX - leftX);
    const turned = Math.atan2(Math.sin(after - before), Math.cos(after - before));
    assert.ok(Math.abs(turned) < (2 * Math.PI) / 180, `outliers turned ${turned} rad`);
    assert.ok(Math.hypot(topX - leftX, topY - leftY) > Math.hypot(600 - 160, 160 - 450) * 1.5, 'outliers scaled out with the fit');
    // With the viewport kept the same graph is not touched: the outliers stay
    // at their pixel and only the pile opens up.
    const kept = relaxKnowledgeGraphLayout(nodes, { width: 1200, height: 900, fitToView: false });
    assert.ok(clearance(nodes, kept) >= 0.85, `clearance ${clearance(nodes, kept)}`);
    for (const id of ['far-left', 'far-top']) {
      const node = nodes.find((candidate) => candidate.id === id)!;
      const [x, y] = kept.get(id)!;
      assert.ok(Math.hypot(x - node.pixel.x, y - node.pixel.y) < 2, `${id} moved ${Math.hypot(x - node.pixel.x, y - node.pixel.y)}px`);
    }
  });

  it('is deterministic and separates coincident markers', () => {
    const nodes: KnowledgeGraphRelaxNode[] = [
      { id: 'a', pixel: { x: 500, y: 400 }, radius: RADIUS, labeled: true },
      { id: 'b', pixel: { x: 500, y: 400 }, radius: RADIUS, labeled: true },
      { id: 'c', pixel: { x: 520, y: 420 }, radius: RADIUS, labeled: false },
    ];
    const first = relaxKnowledgeGraphLayout(nodes, { width: 1000, height: 800 });
    const second = relaxKnowledgeGraphLayout(nodes, { width: 1000, height: 800 });
    assert.deepEqual(first, second);
    assert.ok(clearance(nodes, first) >= 0.85, `clearance ${clearance(nodes, first)}`);
  });

  it('shrinks the label allowance before the markers when the names cannot fit', () => {
    // 60 named markers in a narrow panel: more footprints than the area holds
    // at full size. The markers still do not overlap; the labels give way.
    const nodes = pile(60, 280, 380);
    const positions = relaxKnowledgeGraphLayout(nodes, { width: 560, height: 760 });
    let worstMarker = Infinity;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = positions.get(nodes[i].id)!;
        const b = positions.get(nodes[j].id)!;
        worstMarker = Math.min(worstMarker, Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * RADIUS));
      }
    }
    assert.ok(worstMarker >= 0.9, `marker clearance ${worstMarker}`);
  });
});
