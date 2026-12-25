/**
 * Pure domain model for the Knowledge Network perspective.
 *
 * Tags form a weighted co-occurrence network. Expanding one tag adds the files
 * and directories carrying it, without changing the underlying tag counts.
 */

import type { DirEntry } from '../../shared/ipc-types';
import type {
  SemanticPathInspection,
  SemanticPathStatus,
  SemanticRelation,
  SemanticRelationEndpoint,
} from '../../shared/semantic-relations';
import {
  countTags,
  tagCategory,
  type TagCategory,
} from './tagcloud';

export type KnowledgeNetworkNodeKind = 'tag' | 'file' | 'directory';

export interface KnowledgeNetworkNode {
  id: string;
  kind: KnowledgeNetworkNodeKind;
  label: string;
  count: number;
  tag?: string;
  path?: string;
  relativePath?: string;
  category?: TagCategory;
  /** Path endpoints remain visible after move/delete so they can be relinked. */
  pathStatus?: SemanticPathStatus;
  missing?: boolean;
}

export type KnowledgeNetworkEdgeKind = 'cooccurrence' | 'assignment' | 'semantic';

export interface KnowledgeNetworkEdge {
  id: string;
  source: string;
  target: string;
  kind: KnowledgeNetworkEdgeKind;
  weight: number;
  /** Present only on user-authored semantic statements. */
  relationId?: string;
  relationType?: SemanticRelation['type'];
  directed?: boolean;
}

export interface KnowledgeNetwork {
  nodes: KnowledgeNetworkNode[];
  edges: KnowledgeNetworkEdge[];
  totalEntryCount: number;
  /** Distinct tags remaining after category exclusion, before `maxTags`. */
  totalTagCount: number;
  /** Tags omitted by `maxTags`. */
  hiddenTagCount: number;
  /** Co-occurrence edges omitted by `minWeight` or `maxEdgesPerTag`. */
  hiddenEdgeCount: number;
  /**
   * True when the pair-scan safety budget stopped before every entry was read.
   * Entries are scanned in path order, so the cut is the same for any listing
   * order; every co-occurrence weight is then a lower bound of the real count.
   */
  edgeScanTruncated: boolean;
  /** Matching entries omitted by the expanded-tag safety limit. */
  hiddenFileCount: number;
}

export interface KnowledgeNetworkOptions {
  exclude?: Iterable<TagCategory>;
  maxTags?: number;
  minWeight?: number;
  expandedTag?: string | null;
  maxEdgesPerTag?: number;
}

export interface KnowledgeNetworkProjectionOptions {
  /** Remove tag nodes that have no visible relationship after edge filtering. */
  hideIsolates?: boolean;
  /** Keep only this node, its direct neighbors, and their incident edges. */
  focusNodeId?: string | null;
  /** Selected/expanded nodes remain available even when isolated. */
  preserveNodeIds?: Iterable<string>;
}

const TAG_PREFIX = 'tag:';
const FILE_PREFIX = 'file:';
const DIRECTORY_PREFIX = 'directory:';
const MAX_TAGS = 1000;
const MAX_PAIR_VISITS = 50_000;
const MAX_EXPANDED_ENTRIES = 200;
const MAX_SEMANTIC_NODES = 1000;
const MAX_SEMANTIC_EDGES = 3000;

function relationshipId(kind: 'cooccurrence' | 'assignment', source: string, target: string): string {
  // '>' is percent-encoded, so the separator cannot occur inside an endpoint.
  return `${kind}:${encodeURIComponent(source)}->${encodeURIComponent(target)}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareEdges(left: KnowledgeNetworkEdge, right: KnowledgeNetworkEdge): number {
  return (
    right.weight - left.weight ||
    compareText(left.source, right.source) ||
    compareText(left.target, right.target) ||
    compareText(left.id, right.id)
  );
}

/** Non-positive limits mean unlimited; malformed positive fractions keep one item. */
function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (Number.isNaN(value)) return fallback;
  if (value <= 0 || value === Infinity) return 0;
  if (value === -Infinity) return 0;
  return Math.max(1, Math.floor(value));
}

function normalizeMinWeight(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value) || value === -Infinity) return 1;
  if (value === Infinity) return Infinity;
  return Math.max(1, value);
}

function normalizedTagSet(tags: readonly string[] | undefined): Set<string> {
  const result = new Set<string>();
  if (!tags) return result;
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim();
    if (tag) result.add(tag);
  }
  return result;
}

function tagFromNodeId(id: string): string | null {
  if (!id.startsWith(TAG_PREFIX)) return null;
  const tag = id.slice(TAG_PREFIX.length);
  return tag ? tag : null;
}

/** Build a deterministic tag co-occurrence network, optionally expanded to entries. */
export function buildKnowledgeNetwork(
  entries: readonly DirEntry[],
  tagsByName: ReadonlyMap<string, readonly string[]>,
  options: KnowledgeNetworkOptions = {}
): KnowledgeNetwork {
  const tagLists = entries.map((entry) => tagsByName.get(entry.path));
  const exclude = new Set(options.exclude ?? []);
  const requestedMaxTags = normalizeLimit(options.maxTags, 80);
  // "All" is still bounded: an accidental directory with thousands of unique
  // tags must not allocate a quadratic matrix or freeze the renderer.
  const maxTags = requestedMaxTags === 0 ? MAX_TAGS : Math.min(requestedMaxTags, MAX_TAGS);
  const maxEdgesPerTag = normalizeLimit(options.maxEdgesPerTag, 0);
  const minWeight = normalizeMinWeight(options.minWeight);

  const counts = countTags(tagLists).filter(({ tag }) => !exclude.has(tagCategory(tag)));
  const totalTagCount = counts.length;
  const selectedCounts = counts.slice(0, maxTags);
  const tags = selectedCounts.map(({ tag }) => tag);
  const hiddenTagCount = totalTagCount - tags.length;

  const tagNodes: KnowledgeNetworkNode[] = selectedCounts.map(({ tag, count }) => ({
    id: `${TAG_PREFIX}${tag}`,
    kind: 'tag',
    label: tag,
    count,
    tag,
    category: tagCategory(tag),
  }));

  // Count only pairs that actually occur instead of allocating a T×T matrix.
  // Per-entry duplicates collapse before pair generation. A hard pair-visit
  // budget handles pathological entries carrying hundreds of tags; entries are
  // visited in path order so that budget cuts the same way whatever order the
  // listing arrived in, and a truncated graph stays identical across refreshes.
  const tagIndexes = new Map(tags.map((tag, index) => [tag, index]));
  const pairWeights = new Map<number, number>();
  let pairVisits = 0;
  let edgeScanTruncated = false;
  const scanOrder = entries
    .map((entry, index) => ({ path: entry.path, index }))
    .sort((left, right) => compareText(left.path, right.path) || left.index - right.index);
  outer: for (const { index } of scanOrder) {
    const indexes = [...normalizedTagSet(tagLists[index])]
      .map((tag) => tagIndexes.get(tag))
      .filter((index): index is number => index !== undefined)
      .sort((left, right) => left - right);
    for (let left = 0; left < indexes.length; left += 1) {
      for (let right = left + 1; right < indexes.length; right += 1) {
        if (pairVisits >= MAX_PAIR_VISITS) {
          edgeScanTruncated = true;
          break outer;
        }
        pairVisits += 1;
        const key = indexes[left] * tags.length + indexes[right];
        pairWeights.set(key, (pairWeights.get(key) ?? 0) + 1);
      }
    }
  }

  const candidates: KnowledgeNetworkEdge[] = [];
  let belowMinWeightCount = 0;
  for (const [key, weight] of pairWeights) {
    if (weight < minWeight) {
      belowMinWeightCount += 1;
      continue;
    }
    const sourceIndex = Math.floor(key / tags.length);
    const targetIndex = key % tags.length;
    const source = tagNodes[sourceIndex].id;
    const target = tagNodes[targetIndex].id;
    candidates.push({
      id: relationshipId('cooccurrence', source, target),
      source,
      target,
      kind: 'cooccurrence',
      weight,
    });
  }
  candidates.sort(compareEdges);

  const cooccurrenceEdges: KnowledgeNetworkEdge[] = [];
  if (maxEdgesPerTag === 0) {
    cooccurrenceEdges.push(...candidates);
  } else {
    const degree = new Map<string, number>(tags.map((tag) => [`${TAG_PREFIX}${tag}`, 0]));
    for (const edge of candidates) {
      const sourceDegree = degree.get(edge.source) ?? 0;
      const targetDegree = degree.get(edge.target) ?? 0;
      // An undirected edge consumes one slot at BOTH endpoints. Checking both
      // makes the cap symmetric and avoids a one-sided top-N approximation.
      if (sourceDegree >= maxEdgesPerTag || targetDegree >= maxEdgesPerTag) continue;
      cooccurrenceEdges.push(edge);
      degree.set(edge.source, sourceDegree + 1);
      degree.set(edge.target, targetDegree + 1);
    }
  }

  const entryNodes = new Map<string, KnowledgeNetworkNode>();
  const assignmentEdges = new Map<string, KnowledgeNetworkEdge>();
  let expandedEntryTotal = 0;
  const expandedTag = typeof options.expandedTag === 'string' ? options.expandedTag.trim() : '';
  if (expandedTag && tags.includes(expandedTag)) {
    const source = `${TAG_PREFIX}${expandedTag}`;
    const matchingEntries = entries
      .filter((entry) => normalizedTagSet(tagsByName.get(entry.path)).has(expandedTag))
      .sort((left, right) => compareText(left.path, right.path));
    expandedEntryTotal = matchingEntries.length;
    for (const entry of matchingEntries.slice(0, MAX_EXPANDED_ENTRIES)) {
      const kind: KnowledgeNetworkNodeKind = entry.isDirectory ? 'directory' : 'file';
      const target = `${kind}:${entry.path}`;
      if (!entryNodes.has(target)) {
        entryNodes.set(target, {
          id: target,
          kind,
          label: entry.name,
          count: 1,
          path: entry.path,
        });
      }
      const id = relationshipId('assignment', source, target);
      if (!assignmentEdges.has(id)) {
        assignmentEdges.set(id, {
          id,
          source,
          target,
          kind: 'assignment',
          weight: 1,
        });
      }
    }
  }

  const expandedNodes = [...entryNodes.values()].sort(
    (left, right) =>
      compareText(left.path ?? '', right.path ?? '') || compareText(left.id, right.id)
  );
  const expandedEdges = [...assignmentEdges.values()].sort(
    (left, right) => compareText(left.target, right.target) || compareText(left.id, right.id)
  );

  return {
    nodes: [...tagNodes, ...expandedNodes],
    edges: [...cooccurrenceEdges, ...expandedEdges],
    totalEntryCount: entries.length,
    totalTagCount,
    hiddenTagCount,
    hiddenEdgeCount: belowMinWeightCount + candidates.length - cooccurrenceEdges.length,
    edgeScanTruncated,
    hiddenFileCount: Math.max(0, expandedEntryTotal - entryNodes.size),
  };
}

/**
 * Project the location's authored statements independently of inferred
 * co-occurrence. Relations are location-wide, so endpoints remain visible even
 * when the current directory has no file carrying that tag (count is then 0).
 */
export function buildSemanticKnowledgeNetwork(
  base: KnowledgeNetwork,
  relations: readonly SemanticRelation[],
  inspections: readonly SemanticPathInspection[] = [],
  locationRoot = '',
  tagCounts?: ReadonlyMap<string, number>
): KnowledgeNetwork {
  const baseById = new Map(base.nodes.map((node) => [node.id, node]));
  const statusByPath = new Map(inspections.map((inspection) => [inspection.path, inspection.status]));
  const absolutePath = (relativePath: string): string => {
    if (!locationRoot) return relativePath;
    const separator = locationRoot.includes('\\') ? '\\' : '/';
    return `${locationRoot.replace(/[\\/]+$/, '')}${separator}${relativePath.split('/').join(separator)}`;
  };
  const endpointId = (endpoint: SemanticRelationEndpoint): string =>
    endpoint.kind === 'tag' ? `${TAG_PREFIX}${endpoint.tag}` : `${endpoint.kind}:${absolutePath(endpoint.path)}`;
  const allIds = new Set<string>();
  const usedIds = new Set<string>();
  const endpointById = new Map<string, SemanticRelationEndpoint>();
  const visibleRelations: SemanticRelation[] = [];
  for (const relation of relations) {
    const sourceId = endpointId(relation.source);
    const targetId = endpointId(relation.target);
    allIds.add(sourceId);
    allIds.add(targetId);
    endpointById.set(sourceId, relation.source);
    endpointById.set(targetId, relation.target);
    const newNodeCount = (usedIds.has(sourceId) ? 0 : 1) + (usedIds.has(targetId) ? 0 : 1);
    if (visibleRelations.length >= MAX_SEMANTIC_EDGES || usedIds.size + newNodeCount > MAX_SEMANTIC_NODES) continue;
    visibleRelations.push(relation);
    usedIds.add(sourceId);
    usedIds.add(targetId);
  }
  const nodes = [...usedIds].sort(compareText).map((id): KnowledgeNetworkNode => {
    const endpoint = endpointById.get(id)!;
    const existing = baseById.get(id);
    if (endpoint.kind === 'tag') {
      const count = tagCounts?.get(endpoint.tag) ?? existing?.count ?? 0;
      return existing ? { ...existing, count } : {
        id, kind: 'tag', label: endpoint.tag, count, tag: endpoint.tag, category: tagCategory(endpoint.tag),
      };
    }
    const pathStatus = statusByPath.get(endpoint.path) ?? (existing ? endpoint.kind : 'unknown');
    const label = endpoint.path.split('/').pop() || endpoint.path;
    const absolute = absolutePath(endpoint.path);
    return {
      id,
      kind: endpoint.kind,
      label,
      count: existing ? 1 : 0,
      path: absolute,
      relativePath: endpoint.path,
      pathStatus,
      missing: pathStatus === 'missing' || pathStatus === 'outside' ||
        ((pathStatus === 'file' || pathStatus === 'directory') && pathStatus !== endpoint.kind),
    };
  });
  const edges = visibleRelations.map((relation): KnowledgeNetworkEdge => ({
    id: `semantic:${encodeURIComponent(relation.id)}`,
    source: endpointId(relation.source),
    target: endpointId(relation.target),
    kind: 'semantic',
    weight: 1,
    relationId: relation.id,
    relationType: relation.type,
    directed: relation.type !== 'related',
  }));
  return {
    nodes,
    edges,
    totalEntryCount: base.totalEntryCount,
    totalTagCount: allIds.size,
    hiddenTagCount: allIds.size - usedIds.size,
    hiddenEdgeCount: relations.length - visibleRelations.length,
    edgeScanTruncated: false,
    hiddenFileCount: 0,
  };
}

/** Return the selected node, its direct neighbors, and only its incident edges. */
export function getKnowledgeNeighborhood(
  network: KnowledgeNetwork,
  nodeId: string
): { nodes: KnowledgeNetworkNode[]; edges: KnowledgeNetworkEdge[] } {
  if (typeof nodeId !== 'string' || !network.nodes.some((node) => node.id === nodeId)) {
    return { nodes: [], edges: [] };
  }
  const edges = network.edges.filter((edge) => edge.source === nodeId || edge.target === nodeId);
  const visibleIds = new Set<string>([nodeId]);
  for (const edge of edges) {
    visibleIds.add(edge.source);
    visibleIds.add(edge.target);
  }
  return {
    nodes: network.nodes.filter((node) => visibleIds.has(node.id)),
    edges,
  };
}

/**
 * Project the complete network for display without changing its source counts.
 * Isolated-tag removals contribute to `hiddenTagCount`; a temporary one-hop
 * focus does not, because those other tags are filtered by the explorer mode
 * rather than by the user's isolate control.
 */
export function projectKnowledgeNetwork(
  network: KnowledgeNetwork,
  options: KnowledgeNetworkProjectionOptions = {}
): KnowledgeNetwork {
  if (!options.hideIsolates && !options.focusNodeId) return network;

  let projected = network;
  if (options.hideIsolates) {
    const connected = new Set<string>();
    for (const edge of network.edges) {
      connected.add(edge.source);
      connected.add(edge.target);
    }
    const preserved = new Set(options.preserveNodeIds ?? []);
    const removed = new Set(
      network.nodes
        .filter((node) =>
          node.kind === 'tag' && !connected.has(node.id) && !preserved.has(node.id)
        )
        .map((node) => node.id)
    );
    if (removed.size > 0) {
      projected = {
        ...network,
        nodes: network.nodes.filter((node) => !removed.has(node.id)),
        edges: network.edges.filter(
          (edge) => !removed.has(edge.source) && !removed.has(edge.target)
        ),
        hiddenTagCount: network.hiddenTagCount + removed.size,
      };
    }
  }

  if (!options.focusNodeId) return projected;
  const neighborhood = getKnowledgeNeighborhood(projected, options.focusNodeId);
  return { ...projected, nodes: neighborhood.nodes, edges: neighborhood.edges };
}

/** Return entries carrying `tag`, preserving the input entry order. */
export function entriesForKnowledgeTag(
  entries: readonly DirEntry[],
  tagsByName: ReadonlyMap<string, readonly string[]>,
  tag: string
): DirEntry[] {
  if (typeof tag !== 'string' || !tag.trim()) return [];
  const wanted = tag.trim();
  return entries.filter((entry) => normalizedTagSet(tagsByName.get(entry.path)).has(wanted));
}

/** Resolve the entries represented by a network edge; malformed edges yield none. */
export function entriesForKnowledgeEdge(
  entries: readonly DirEntry[],
  tagsByName: ReadonlyMap<string, readonly string[]>,
  edge: KnowledgeNetworkEdge
): DirEntry[] {
  if (!edge || typeof edge.source !== 'string' || typeof edge.target !== 'string') return [];

  if (edge.kind === 'cooccurrence') {
    const sourceTag = tagFromNodeId(edge.source);
    const targetTag = tagFromNodeId(edge.target);
    if (!sourceTag || !targetTag || sourceTag === targetTag) return [];
    const sourceEntries = entriesForKnowledgeTag(entries, tagsByName, sourceTag);
    return sourceEntries.filter((entry) =>
      normalizedTagSet(tagsByName.get(entry.path)).has(targetTag)
    );
  }

  if (edge.kind === 'assignment') {
    if (!tagFromNodeId(edge.source)) return [];
    const isDirectory = edge.target.startsWith(DIRECTORY_PREFIX);
    const isFile = edge.target.startsWith(FILE_PREFIX);
    if (isDirectory === isFile) return [];
    const path = edge.target.slice((isDirectory ? DIRECTORY_PREFIX : FILE_PREFIX).length);
    if (!path) return [];
    const match = entries.find(
      (entry) => entry.path === path && entry.isDirectory === isDirectory
    );
    return match ? [match] : [];
  }

  return [];
}
