import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { KnowledgeNetwork } from '-/domain/knowledge-network';
import { DEFAULT_SHOWN_CATEGORIES } from '-/domain/perspective-prefs';
import { SEMANTIC_RELATION_TYPES } from '-/../shared/semantic-relations';
import { buildKnowledgeGraphExport, serializeKnowledgeGraphExport, type KnowledgeGraphExportInput } from './exportModel';

const network: KnowledgeNetwork = {
  nodes: [
    { id: 'tag:music', kind: 'tag', label: 'music', count: 2, tag: 'music' },
    { id: 'file:C:\\root\\a.txt', kind: 'file', label: 'a.txt', count: 1, path: 'C:\\root\\a.txt' },
    { id: 'file:docs/b.txt', kind: 'file', label: 'b.txt', count: 1, path: 'C:\\root\\docs\\b.txt', relativePath: 'docs/b.txt' },
  ],
  edges: [{ id: 'assignment:absolute->path', source: 'tag:music', target: 'file:C:\\root\\a.txt', kind: 'assignment', weight: 1 }],
  totalEntryCount: 2, totalTagCount: 1, hiddenTagCount: 0, hiddenEdgeCount: 0, edgeScanTruncated: false, hiddenFileCount: 0,
};
const input: KnowledgeGraphExportInput = {
  network,
  prefs: {
    graphMode: 'semantic', shown: [...DEFAULT_SHOWN_CATEGORIES], minWeight: 1, maxTags: 80,
    neighborhoodMode: false, hideIsolates: false, reduceLabels: false, semanticRelationTypes: [...SEMANTIC_RELATION_TYPES],
    semanticNodeKinds: ['tag', 'file', 'directory'], semanticNeighborhoodDepth: 0,
  },
  focusNodeId: 'tag:music',
  pathQuery: { sourceId: 'tag:music', targetId: 'file:C:\\root\\a.txt', direction: 'undirected' },
  pathResult: {
    nodeIds: ['tag:music', 'file:C:\\root\\a.txt'], edgeIds: ['assignment:absolute->path'],
    steps: [{ edgeId: 'assignment:absolute->path', from: 'tag:music', to: 'file:C:\\root\\a.txt', direction: 'undirected' }],
  },
  locationRoot: 'C:\\root', exportedAt: '2026-12-24T00:00:00.000Z',
};

describe('knowledge graph JSON export', () => {
  it('exports visible topology and path with portable ids and relative paths', () => {
    const result = buildKnowledgeGraphExport(input);
    assert.equal(result.format, 'whale-knowledge-graph-view');
    assert.equal(result.network.nodes.length, 3);
    assert.equal(result.network.edges.length, 1);
    assert.equal(result.path?.steps.length, 1);
    assert.equal(result.network.nodes.find((node) => node.label === 'a.txt')?.relativePath, 'a.txt');
    assert.equal(result.network.nodes.find((node) => node.label === 'b.txt')?.relativePath, 'docs/b.txt');
    assert.match(result.network.nodes[0]?.id ?? '', /^n\d{4}$/);
    const serialized = serializeKnowledgeGraphExport(input);
    assert.ok(!serialized.includes('C:\\\\root'));
    assert.ok(!serialized.includes('assignment:absolute'));
    assert.ok(serialized.endsWith('\n'));
  });

  it('omits unavailable query ids and paths outside the location root', () => {
    const result = buildKnowledgeGraphExport({
      ...input,
      pathQuery: { sourceId: 'tag:missing', targetId: 'tag:music', direction: 'directed' },
      network: { ...network, nodes: [{ ...network.nodes[1]!, id: 'file:outside', path: 'D:\\outside.txt' }] },
    });
    assert.equal(result.view.pathQuery, null);
    assert.equal(result.network.nodes[0]?.relativePath, undefined);
    assert.ok(!JSON.stringify(result).includes('D:\\outside'));
  });
});
