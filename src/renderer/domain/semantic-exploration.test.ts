import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DirEntry } from '../../shared/ipc-types';
import type { KnowledgeNetwork } from './knowledge-network';
import {
  entriesForSemanticNode,
  filterSemanticNetwork,
  findShortestSemanticPath,
  projectSemanticNeighborhood,
  projectSemanticPath,
} from './semantic-exploration';

function fixture(): KnowledgeNetwork {
  return {
    nodes: [
      { id: 'tag:a', kind: 'tag', label: 'a', tag: 'a', count: 2 },
      { id: 'tag:b', kind: 'tag', label: 'b', tag: 'b', count: 1 },
      { id: 'tag:c', kind: 'tag', label: 'c', tag: 'c', count: 1 },
      { id: 'file:C:/root/score.txt', kind: 'file', label: 'score.txt', path: 'C:/root/score.txt', count: 1 },
      { id: 'directory:C:/root', kind: 'directory', label: 'root', path: 'C:/root', count: 1 },
    ],
    edges: [
      { id: 'r1', source: 'tag:a', target: 'tag:b', kind: 'semantic', relationType: 'depends-on', directed: true, weight: 1 },
      { id: 'r2', source: 'tag:b', target: 'tag:c', kind: 'semantic', relationType: 'references', directed: true, weight: 1 },
      { id: 'r3', source: 'tag:c', target: 'file:C:/root/score.txt', kind: 'semantic', relationType: 'related', directed: false, weight: 1 },
      { id: 'r4', source: 'file:C:/root/score.txt', target: 'directory:C:/root', kind: 'semantic', relationType: 'part-of', directed: true, weight: 1 },
    ],
    totalEntryCount: 4,
    totalTagCount: 3,
    hiddenTagCount: 0,
    hiddenEdgeCount: 0,
    edgeScanTruncated: false,
    hiddenFileCount: 0,
  };
}

function entry(path: string, isDirectory = false): DirEntry {
  return { path, name: path.split('/').pop(), isDirectory } as DirEntry;
}

describe('semantic exploration filters and neighborhoods', () => {
  it('filters relation types while retaining isolated nodes of allowed kinds', () => {
    const result = filterSemanticNetwork(fixture(), { relationTypes: ['depends-on'], nodeKinds: ['tag', 'file', 'directory'] });
    assert.deepEqual(result.edges.map((edge) => edge.id), ['r1']);
    assert.equal(result.nodes.length, 5);
    assert.equal(result.hiddenEdgeCount, 3);
  });

  it('removes excluded endpoint kinds and every incident edge', () => {
    const result = filterSemanticNetwork(fixture(), { relationTypes: ['depends-on', 'references', 'related', 'part-of'], nodeKinds: ['tag'] });
    assert.deepEqual(result.nodes.map((node) => node.id), ['tag:a', 'tag:b', 'tag:c']);
    assert.deepEqual(result.edges.map((edge) => edge.id), ['r1', 'r2']);
    assert.equal(result.hiddenTagCount, 2);
    assert.equal(result.hiddenEdgeCount, 2);
  });

  it('projects one and two undirected neighborhood hops without following arrow semantics', () => {
    const one = projectSemanticNeighborhood(fixture(), 'tag:b', 1);
    assert.deepEqual(one.nodes.map((node) => node.id), ['tag:a', 'tag:b', 'tag:c']);
    assert.deepEqual(one.edges.map((edge) => edge.id), ['r1', 'r2']);
    const two = projectSemanticNeighborhood(fixture(), 'tag:b', 2);
    assert.equal(two.nodes.length, 4);
    assert.deepEqual(two.edges.map((edge) => edge.id), ['r1', 'r2', 'r3']);
    assert.equal(projectSemanticNeighborhood(fixture(), 'tag:b', 0).nodes.length, 5);
  });

  it('does not add cross edges between nodes on the outermost neighborhood layer', () => {
    const network = fixture();
    network.edges.push({ id: 'outer', source: 'tag:a', target: 'tag:c', kind: 'semantic', relationType: 'related', directed: false, weight: 1 });
    const result = projectSemanticNeighborhood(network, 'tag:b', 1);
    assert.ok(!result.edges.some((edge) => edge.id === 'outer'));
  });
});

describe('shortest semantic paths', () => {
  it('respects directed edges and traverses symmetric related statements', () => {
    const result = findShortestSemanticPath(fixture(), 'tag:a', 'file:C:/root/score.txt', 'directed');
    assert.deepEqual(result?.edgeIds, ['r1', 'r2', 'r3']);
    assert.deepEqual(result?.steps.map((step) => step.direction), ['forward', 'forward', 'undirected']);
    assert.equal(findShortestSemanticPath(fixture(), 'file:C:/root/score.txt', 'tag:a', 'directed'), null);
  });

  it('supports undirected exploration and projects only the path', () => {
    const network = fixture();
    const result = findShortestSemanticPath(network, 'file:C:/root/score.txt', 'tag:a', 'undirected');
    assert.deepEqual(result?.edgeIds, ['r3', 'r2', 'r1']);
    assert.deepEqual(result?.steps.map((step) => step.direction), ['undirected', 'backward', 'backward']);
    const projected = projectSemanticPath(network, result!);
    assert.equal(projected.nodes.length, 4);
    assert.equal(projected.edges.length, 3);
    assert.equal(projected.hiddenTagCount, 1);
    assert.equal(projected.hiddenEdgeCount, 1);
  });

  it('handles self paths, unknown endpoints and deterministic parallel edges', () => {
    assert.deepEqual(findShortestSemanticPath(fixture(), 'tag:a', 'tag:a'), { nodeIds: ['tag:a'], edgeIds: [], steps: [] });
    assert.equal(findShortestSemanticPath(fixture(), 'tag:missing', 'tag:a'), null);
    const parallel = fixture();
    parallel.edges.unshift({ ...parallel.edges[0], id: 'r0' });
    assert.equal(findShortestSemanticPath(parallel, 'tag:a', 'tag:b')?.edgeIds[0], 'r0');
  });
});

describe('explicit semantic related entries', () => {
  const entries = [
    entry('C:/root', true),
    entry('C:/root/score.txt'),
    entry('C:/root/sub/nested.txt'),
    entry('C:/root/other.txt'),
    entry('C:/rooted/outside.txt'),
  ];
  const tags = new Map([
    ['C:/root/score.txt', ['Music']],
    ['C:/root/other.txt', ['Other']],
  ]);

  it('resolves tags, files and true directory descendants without global filtering', () => {
    const network = fixture();
    assert.equal(entriesForSemanticNode(entries, tags, network.nodes[0]).total, 0);
    assert.equal(entriesForSemanticNode(entries, tags, { ...network.nodes[0], tag: 'Music' }).total, 1);
    assert.equal(entriesForSemanticNode(entries, tags, network.nodes[3]).total, 1);
    const directory = entriesForSemanticNode(entries, tags, network.nodes[4]);
    assert.equal(directory.total, 4);
    assert.ok(!directory.entries.some((item) => item.path === 'C:/rooted/outside.txt'));
  });

  it('bounds the rendered result while retaining the total count', () => {
    const result = entriesForSemanticNode(entries, tags, fixture().nodes[4], 2);
    assert.equal(result.entries.length, 2);
    assert.equal(result.total, 4);
    assert.equal(result.truncated, true);
  });

  it('handles filesystem roots and trims tags consistently with network construction', () => {
    const windowsRoot = { ...fixture().nodes[4], path: 'C:\\' };
    assert.equal(entriesForSemanticNode([entry('c:/one.txt'), entry('C:/two/three.txt')], new Map(), windowsRoot).total, 2);
    const posixRoot = { ...fixture().nodes[4], path: '/' };
    assert.equal(entriesForSemanticNode([entry('/one.txt'), entry('/two/three.txt')], new Map(), posixRoot).total, 2);
    const tagNode = { ...fixture().nodes[0], tag: 'Music' };
    const spacedTags = new Map([['C:/root/score.txt', ['  Music  ']]]);
    assert.equal(entriesForSemanticNode(entries, spacedTags, tagNode).total, 1);
  });
});
