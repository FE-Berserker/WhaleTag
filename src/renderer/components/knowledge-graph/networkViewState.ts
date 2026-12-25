import type { KnowledgeNetwork, KnowledgeNetworkEdge, KnowledgeNetworkNodeKind } from '-/domain/knowledge-network';
import type { SemanticNeighborhoodDepth } from '-/domain/semantic-exploration';
import { isSemanticRelationType, SEMANTIC_RELATION_TYPES, type SemanticRelationType } from '-/../shared/semantic-relations';
import type { TagCategory } from '-/domain/tagcloud';
import { DEFAULT_SHOWN_CATEGORIES, FILTERABLE_CATEGORIES } from '-/domain/perspective-prefs';

export const NETWORK_MIN_WEIGHTS = [1, 2, 3, 5] as const;
export const NETWORK_TAG_LIMITS = [20, 50, 80, 150, 0] as const;
export const KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD = 120;

export interface NetworkPrefs {
  graphMode: 'cooccurrence' | 'semantic';
  shown: TagCategory[];
  minWeight: number;
  maxTags: number;
  neighborhoodMode: boolean;
  hideIsolates: boolean;
  semanticRelationTypes: SemanticRelationType[];
  semanticNodeKinds: KnowledgeNetworkNodeKind[];
  semanticNeighborhoodDepth: SemanticNeighborhoodDepth;
}

export function normalizeNetworkPrefs(stored: Partial<NetworkPrefs>): NetworkPrefs {
  return {
    graphMode: stored.graphMode === 'semantic' ? 'semantic' : 'cooccurrence',
    shown: Array.isArray(stored.shown)
      ? stored.shown.filter((category) => FILTERABLE_CATEGORIES.includes(category))
      : [...DEFAULT_SHOWN_CATEGORIES],
    minWeight: typeof stored.minWeight === 'number' && NETWORK_MIN_WEIGHTS.includes(stored.minWeight as 1)
      ? stored.minWeight
      : 1,
    maxTags: typeof stored.maxTags === 'number' && NETWORK_TAG_LIMITS.includes(stored.maxTags as 20)
      ? stored.maxTags
      : 80,
    neighborhoodMode: stored.neighborhoodMode === true,
    hideIsolates: stored.hideIsolates === true,
    semanticRelationTypes: Array.isArray(stored.semanticRelationTypes)
      ? [...new Set(stored.semanticRelationTypes.filter(isSemanticRelationType))]
      : [...SEMANTIC_RELATION_TYPES],
    semanticNodeKinds: Array.isArray(stored.semanticNodeKinds)
      ? [...new Set(stored.semanticNodeKinds.filter((kind): kind is KnowledgeNetworkNodeKind => kind === 'tag' || kind === 'file' || kind === 'directory'))]
      : ['tag', 'file', 'directory'],
    semanticNeighborhoodDepth: stored.semanticNeighborhoodDepth === 1 || stored.semanticNeighborhoodDepth === 2 || stored.semanticNeighborhoodDepth === 3
      ? stored.semanticNeighborhoodDepth
      : 0,
  };
}

export function retainedNeighborhoodFocus(
  currentFocusId: string | null,
  edge: KnowledgeNetworkEdge | null,
  neighborhoodMode: boolean
): string | null {
  if (!neighborhoodMode || !currentFocusId || !edge) return null;
  return edge.source === currentFocusId || edge.target === currentFocusId ? currentFocusId : null;
}

/**
 * The isolate toggle exists only in the co-occurrence explorer. A pref saved
 * there must not thin out the semantic graph, where nothing lets the user undo
 * it; hiding a large mostly-isolated graph automatically applies to both modes.
 */
export function effectiveIsolateHiding(options: {
  graphMode: NetworkPrefs['graphMode'];
  hideIsolates: boolean;
  autoHideIsolates: boolean;
}): boolean {
  return options.autoHideIsolates || (options.graphMode === 'cooccurrence' && options.hideIsolates);
}

export type NetworkEmptyReason =
  | 'noTaggedEntries'
  | 'noMatchingTags'
  | 'isolatesHidden'
  | 'noRelations'
  | 'noMatchingRelations';

/**
 * Why the canvas is empty, so the empty state can offer the one action that
 * fixes it instead of a reset that changes nothing. `exploredNodeCount` counts
 * the nodes the explorer keeps before isolate hiding, `unfilteredNodeCount`
 * the nodes before the semantic relation / kind filters.
 */
export function networkEmptyReason(options: {
  graphMode: NetworkPrefs['graphMode'];
  hasTaggedEntries: boolean;
  unfilteredNodeCount: number;
  exploredNodeCount: number;
  hideIsolates: boolean;
}): NetworkEmptyReason {
  if (options.exploredNodeCount > 0) {
    if (options.hideIsolates) return 'isolatesHidden';
    return options.graphMode === 'semantic' ? 'noMatchingRelations' : 'noMatchingTags';
  }
  if (options.graphMode === 'semantic') {
    return options.unfilteredNodeCount > 0 ? 'noMatchingRelations' : 'noRelations';
  }
  return options.hasTaggedEntries ? 'noMatchingTags' : 'noTaggedEntries';
}

/** Large sparse graphs must not turn hundreds of unrelated tags into a ring. */
export function isolatedKnowledgeTagCount(network: KnowledgeNetwork): number {
  const connected = new Set<string>();
  for (const edge of network.edges) {
    connected.add(edge.source);
    connected.add(edge.target);
  }
  return network.nodes.filter((node) => node.kind === 'tag' && !connected.has(node.id)).length;
}

export function shouldAutoHideKnowledgeIsolates(network: KnowledgeNetwork): boolean {
  const tagCount = network.nodes.filter((node) => node.kind === 'tag').length;
  return tagCount > KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD &&
    isolatedKnowledgeTagCount(network) * 2 > tagCount;
}

/** Selection in a large graph opens a useful local context instead of only dimming a ring. */
export function automaticKnowledgeFocusNodeId(
  network: KnowledgeNetwork,
  selectedNodeId: string | null,
  selectedEdge: KnowledgeNetworkEdge | null
): string | null {
  const tagCount = network.nodes.filter((node) => node.kind === 'tag').length;
  if (tagCount <= KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD) return null;
  if (selectedNodeId && network.nodes.some((node) => node.id === selectedNodeId)) return selectedNodeId;
  return selectedEdge && network.nodes.some((node) => node.id === selectedEdge.source)
    ? selectedEdge.source
    : null;
}

export function knowledgeNetworkTopologyKey(network: KnowledgeNetwork): string {
  return JSON.stringify([
    network.nodes.map((node) => node.id).sort(),
    network.edges.map((edge) => [edge.id, edge.source, edge.target, edge.relationType]).sort(),
  ]);
}

/** Which panel the right-hand column shows when both a selection and the settings are available. */
export type GraphSideTab = 'settings' | 'details';

export interface GraphSidePanelState {
  settingsOpen: boolean;
  sideTab: GraphSideTab;
}

/**
 * What the toolbar gear does with the side column: open the settings, switch
 * back to them when the column is showing the details (an open selection or
 * the default details after a selection was cleared), or collapse the column
 * when the settings are already showing. The gear is "selected" exactly while
 * the settings are showing, so one click always reaches the highlighted state.
 */
export function nextSidePanelOnSettingsToggle(state: GraphSidePanelState): GraphSidePanelState {
  if (!state.settingsOpen || state.sideTab !== 'settings') return { settingsOpen: true, sideTab: 'settings' };
  return { ...state, settingsOpen: false };
}

/** Closing the settings from the panel: fall back to the open selection's details, or collapse the column. */
export function nextSidePanelOnSettingsClose(state: GraphSidePanelState, hasDetails: boolean): GraphSidePanelState {
  return hasDetails ? { ...state, sideTab: 'details' } : { ...state, settingsOpen: false };
}
