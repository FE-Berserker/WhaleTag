import type { KnowledgeNetwork } from '-/domain/knowledge-network';
import type { SemanticPathDirection, SemanticPathResult } from '-/domain/semantic-exploration';
import { isSameOrDescendant } from '-/services/path-util';
import type { NetworkPrefs } from './networkViewState';

export const KNOWLEDGE_GRAPH_EXPORT_FORMAT = 'whale-knowledge-graph-view' as const;
export const MAX_KNOWLEDGE_GRAPH_EXPORT_BYTES = 16 * 1024 * 1024;

export interface KnowledgeGraphExportInput {
  network: KnowledgeNetwork;
  prefs: NetworkPrefs;
  focusNodeId: string | null;
  pathQuery: { sourceId: string; targetId: string; direction: SemanticPathDirection } | null;
  pathResult: SemanticPathResult | null;
  locationRoot?: string;
  exportedAt: string;
}

function portablePath(nodePath: string | undefined, relativePath: string | undefined, root: string | undefined): string | undefined {
  if (relativePath) return relativePath.replace(/\\/g, '/');
  if (!nodePath || !root || !isSameOrDescendant(root, nodePath)) return undefined;
  return nodePath.slice(root.length).replace(/^[\\/]+/, '').replace(/\\/g, '/') || '.';
}

/**
 * A portable, privacy-conscious snapshot. Internal ids are remapped because
 * co-occurrence entry ids can contain absolute paths; no location root is exported.
 */
export function buildKnowledgeGraphExport(input: KnowledgeGraphExportInput) {
  const nodes = [...input.network.nodes].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ids = new Map(nodes.map((node, index) => [node.id, `n${String(index + 1).padStart(4, '0')}`]));
  const mapId = (id: string): string | null => ids.get(id) ?? null;
  const exportedNodes = nodes.map((node) => ({
    id: ids.get(node.id)!,
    kind: node.kind,
    label: node.label,
    count: node.count,
    ...(node.tag !== undefined ? { tag: node.tag } : {}),
    ...(node.category !== undefined ? { category: node.category } : {}),
    ...(portablePath(node.path, node.relativePath, input.locationRoot) !== undefined
      ? { relativePath: portablePath(node.path, node.relativePath, input.locationRoot) }
      : {}),
    ...(node.pathStatus ? { pathStatus: node.pathStatus } : {}),
    ...(node.missing ? { missing: true } : {}),
  }));
  const edges = [...input.network.edges].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map((edge, index) => ({
    id: `e${String(index + 1).padStart(4, '0')}`,
    source: mapId(edge.source),
    target: mapId(edge.target),
    kind: edge.kind,
    weight: edge.weight,
    ...(edge.relationId ? { relationId: edge.relationId } : {}),
    ...(edge.relationType ? { relationType: edge.relationType } : {}),
    ...(edge.directed !== undefined ? { directed: edge.directed } : {}),
  })).filter((edge) => edge.source !== null && edge.target !== null);
  const pathQuerySource = input.pathQuery ? mapId(input.pathQuery.sourceId) : null;
  const pathQueryTarget = input.pathQuery ? mapId(input.pathQuery.targetId) : null;
  return {
    format: KNOWLEDGE_GRAPH_EXPORT_FORMAT,
    version: 1,
    exportedAt: input.exportedAt,
    view: {
      ...input.prefs,
      focusNodeId: input.focusNodeId ? mapId(input.focusNodeId) : null,
      pathQuery: input.pathQuery && pathQuerySource && pathQueryTarget
        ? { sourceId: pathQuerySource, targetId: pathQueryTarget, direction: input.pathQuery.direction }
        : null,
    },
    network: {
      nodes: exportedNodes,
      edges,
      totalEntryCount: input.network.totalEntryCount,
      totalTagCount: input.network.totalTagCount,
      hiddenTagCount: input.network.hiddenTagCount,
      hiddenEdgeCount: input.network.hiddenEdgeCount,
      edgeScanTruncated: input.network.edgeScanTruncated,
      hiddenFileCount: input.network.hiddenFileCount,
    },
    path: input.pathResult ? {
      nodeIds: input.pathResult.nodeIds.map(mapId).filter((id): id is string => id !== null),
      steps: input.pathResult.steps.map((step) => ({
        from: mapId(step.from), to: mapId(step.to), direction: step.direction,
      })).filter((step) => step.from !== null && step.to !== null),
    } : null,
  };
}

export function serializeKnowledgeGraphExport(input: KnowledgeGraphExportInput): string {
  const text = `${JSON.stringify(buildKnowledgeGraphExport(input), null, 2)}\n`;
  if (new TextEncoder().encode(text).byteLength > MAX_KNOWLEDGE_GRAPH_EXPORT_BYTES) {
    throw new Error('Knowledge graph export exceeds 16 MiB');
  }
  return text;
}
