import type { DirEntry } from '../../shared/ipc-types';
import type { SemanticRelationType } from '../../shared/semantic-relations';
import type {
  KnowledgeNetwork,
  KnowledgeNetworkEdge,
  KnowledgeNetworkNode,
  KnowledgeNetworkNodeKind,
} from './knowledge-network';

export type SemanticNeighborhoodDepth = 0 | 1 | 2 | 3;
export type SemanticPathDirection = 'directed' | 'undirected';

export interface SemanticExplorationFilter {
  relationTypes: readonly SemanticRelationType[];
  nodeKinds: readonly KnowledgeNetworkNodeKind[];
}

export interface SemanticPathStep {
  edgeId: string;
  from: string;
  to: string;
  direction: 'forward' | 'backward' | 'undirected';
}

export interface SemanticPathResult {
  nodeIds: string[];
  edgeIds: string[];
  steps: SemanticPathStep[];
}

export interface SemanticRelatedEntries {
  entries: DirEntry[];
  total: number;
  truncated: boolean;
}

function subsetNetwork(network: KnowledgeNetwork, nodeIds: Set<string>, edges: KnowledgeNetworkEdge[]): KnowledgeNetwork {
  const nodes = network.nodes.filter((node) => nodeIds.has(node.id));
  return {
    ...network,
    nodes,
    edges,
    hiddenTagCount: network.hiddenTagCount + network.nodes.length - nodes.length,
    hiddenEdgeCount: network.hiddenEdgeCount + network.edges.length - edges.length,
  };
}

/** Filter only user-authored statements; both endpoint kinds must remain visible. */
export function filterSemanticNetwork(
  network: KnowledgeNetwork,
  filter: SemanticExplorationFilter
): KnowledgeNetwork {
  const relationTypes = new Set(filter.relationTypes);
  const nodeKinds = new Set(filter.nodeKinds);
  const nodes = network.nodes.filter((node) => nodeKinds.has(node.kind));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = network.edges.filter((edge) =>
    edge.kind === 'semantic' &&
    edge.relationType !== undefined &&
    relationTypes.has(edge.relationType) &&
    nodeIds.has(edge.source) &&
    nodeIds.has(edge.target)
  );
  return subsetNetwork(network, nodeIds, edges);
}

/** Neighborhood context ignores arrow direction; path finding below does not. */
export function projectSemanticNeighborhood(
  network: KnowledgeNetwork,
  focusNodeId: string | null,
  depth: SemanticNeighborhoodDepth
): KnowledgeNetwork {
  if (!focusNodeId || depth === 0 || !network.nodes.some((node) => node.id === focusNodeId)) return network;
  const distances = new Map<string, number>([[focusNodeId, 0]]);
  const edgeIds = new Set<string>();
  const adjacency = new Map<string, KnowledgeNetworkEdge[]>();
  for (const edge of network.edges) {
    if (edge.kind !== 'semantic') continue;
    const sourceEdges = adjacency.get(edge.source) ?? [];
    sourceEdges.push(edge);
    adjacency.set(edge.source, sourceEdges);
    const targetEdges = adjacency.get(edge.target) ?? [];
    targetEdges.push(edge);
    adjacency.set(edge.target, targetEdges);
  }
  const queue = [focusNodeId];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const currentDepth = distances.get(current) ?? 0;
    if (currentDepth >= depth) continue;
    for (const edge of adjacency.get(current) ?? []) {
      const next = edge.source === current ? edge.target : edge.target === current ? edge.source : null;
      if (!next) continue;
      edgeIds.add(edge.id);
      if (!distances.has(next)) {
        distances.set(next, currentDepth + 1);
        queue.push(next);
      }
    }
  }
  const edges = network.edges.filter((edge) => edgeIds.has(edge.id));
  return subsetNetwork(network, new Set(distances.keys()), edges);
}

type AdjacencyStep = SemanticPathStep;

/**
 * Deterministic breadth-first shortest path. Directed statements only traverse
 * source→target; symmetric `related` statements traverse in both directions.
 */
export function findShortestSemanticPath(
  network: KnowledgeNetwork,
  sourceId: string | null,
  targetId: string | null,
  direction: SemanticPathDirection = 'directed'
): SemanticPathResult | null {
  if (!sourceId || !targetId) return null;
  const nodeIds = new Set(network.nodes.map((node) => node.id));
  if (!nodeIds.has(sourceId) || !nodeIds.has(targetId)) return null;
  if (sourceId === targetId) return { nodeIds: [sourceId], edgeIds: [], steps: [] };

  const adjacency = new Map<string, AdjacencyStep[]>();
  const connect = (from: string, to: string, edge: KnowledgeNetworkEdge, stepDirection: SemanticPathStep['direction']) => {
    const steps = adjacency.get(from) ?? [];
    steps.push({ edgeId: edge.id, from, to, direction: stepDirection });
    adjacency.set(from, steps);
  };
  for (const edge of network.edges) {
    if (edge.kind !== 'semantic' || !nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
    connect(edge.source, edge.target, edge, edge.directed === false ? 'undirected' : 'forward');
    if (direction === 'undirected' || edge.directed === false) {
      connect(edge.target, edge.source, edge, edge.directed === false ? 'undirected' : 'backward');
    }
  }
  for (const steps of adjacency.values()) {
    steps.sort((left, right) => left.to.localeCompare(right.to) || left.edgeId.localeCompare(right.edgeId));
  }

  const previous = new Map<string, AdjacencyStep>();
  const visited = new Set([sourceId]);
  const queue = [sourceId];
  for (let index = 0; index < queue.length && !visited.has(targetId); index += 1) {
    const current = queue[index];
    for (const step of adjacency.get(current) ?? []) {
      if (visited.has(step.to)) continue;
      visited.add(step.to);
      previous.set(step.to, step);
      queue.push(step.to);
      if (step.to === targetId) break;
    }
  }
  if (!visited.has(targetId)) return null;

  const steps: SemanticPathStep[] = [];
  let current = targetId;
  while (current !== sourceId) {
    const step = previous.get(current);
    if (!step) return null;
    steps.push(step);
    current = step.from;
  }
  steps.reverse();
  return {
    nodeIds: [sourceId, ...steps.map((step) => step.to)],
    edgeIds: steps.map((step) => step.edgeId),
    steps,
  };
}

export function projectSemanticPath(network: KnowledgeNetwork, path: SemanticPathResult): KnowledgeNetwork {
  const nodeIds = new Set(path.nodeIds);
  const edgeIds = new Set(path.edgeIds);
  return subsetNetwork(network, nodeIds, network.edges.filter((edge) => edgeIds.has(edge.id)));
}

function normalizeEntryPath(value: string): string {
  const path = value.replace(/\\/g, '/');
  if (path === '/') return '/';
  if (/^[A-Za-z]:\/+$/.test(path)) return `${path[0]}:/`;
  return path.replace(/\/+$/, '');
}

function sameOrDescendant(entryPath: string, directoryPath: string): boolean {
  let entry = normalizeEntryPath(entryPath);
  let directory = normalizeEntryPath(directoryPath);
  if (/^[A-Za-z]:\//.test(directory) || /^[A-Za-z]:\//.test(entry)) {
    entry = entry.toLowerCase();
    directory = directory.toLowerCase();
  }
  if (!directory) return false;
  const prefix = directory.endsWith('/') ? directory : `${directory}/`;
  return entry === directory || entry.startsWith(prefix);
}

function samePath(left: string, right: string): boolean {
  let a = normalizeEntryPath(left);
  let b = normalizeEntryPath(right);
  if (/^[A-Za-z]:\//.test(a) || /^[A-Za-z]:\//.test(b)) {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  return a === b;
}

/** Return an explicit, bounded result list without changing global file filters. */
export function entriesForSemanticNode(
  entries: readonly DirEntry[],
  tagsByName: ReadonlyMap<string, readonly string[]>,
  node: KnowledgeNetworkNode | null,
  limit = 200
): SemanticRelatedEntries {
  if (!node) return { entries: [], total: 0, truncated: false };
  const maximum = Math.max(1, Math.floor(limit));
  const matches: DirEntry[] = [];
  let total = 0;
  for (const entry of entries) {
    const match = node.kind === 'tag'
      ? (tagsByName.get(entry.path) ?? []).some((tag) => tag.trim() === node.tag?.trim())
      : node.kind === 'file'
      ? !!node.path && samePath(entry.path, node.path)
      : !!node.path && sameOrDescendant(entry.path, node.path);
    if (!match) continue;
    total += 1;
    if (matches.length < maximum) matches.push(entry);
  }
  return { entries: matches, total, truncated: total > matches.length };
}
