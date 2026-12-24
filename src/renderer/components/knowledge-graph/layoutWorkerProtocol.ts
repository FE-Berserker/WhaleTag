import type { KnowledgeNetwork } from '-/domain/knowledge-network';

export interface KnowledgeLayoutPoint { x: number; y: number }
export type KnowledgeLayoutPositions = Readonly<Record<string, KnowledgeLayoutPoint>>;
export interface KnowledgeLayoutRequest {
  nodes: Array<{ id: string; size: number }>;
  edges: Array<{ id: string; source: string; target: string; weight: number }>;
}
export type KnowledgeLayoutResponse =
  | { positions: KnowledgeLayoutPositions; error?: never }
  | { positions?: never; error: string };

export function createKnowledgeLayoutRequest(network: KnowledgeNetwork): KnowledgeLayoutRequest {
  return {
    nodes: network.nodes.map((node) => ({
      id: node.id,
      size: Math.min(72, Math.max(36, 30 + Math.sqrt(node.count) * 8)),
    })),
    edges: network.edges.map((edge) => ({
      id: edge.id, source: edge.source, target: edge.target, weight: edge.weight,
    })),
  };
}
