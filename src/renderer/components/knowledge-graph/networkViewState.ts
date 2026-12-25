import type { KnowledgeNetwork, KnowledgeNetworkEdge, KnowledgeNetworkNodeKind } from '-/domain/knowledge-network';
import type { SemanticNeighborhoodDepth } from '-/domain/semantic-exploration';
import { isSemanticRelationType, SEMANTIC_RELATION_TYPES, type SemanticRelationType } from '-/../shared/semantic-relations';
import type { TagCategory } from '-/domain/tagcloud';
import { DEFAULT_SHOWN_CATEGORIES, FILTERABLE_CATEGORIES } from '-/domain/perspective-prefs';

export const NETWORK_MIN_WEIGHTS = [1, 2, 3, 5] as const;
export const NETWORK_TAG_LIMITS = [20, 50, 80, 150, 0] as const;
export const KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD = 120;
/** Up to this many tags every name is drawn whatever the settings say. */
export const KNOWLEDGE_GRAPH_FULL_LABEL_LIMIT = 35;
/** The reduced label mode keeps this many names: the most frequently used tags. */
export const KNOWLEDGE_GRAPH_IMPORTANT_LABEL_COUNT = 12;
export type KnowledgeGraphLayoutMode = 'wide' | 'compact' | 'narrow';
/** Node names take turns on the four sides of their marker so neighbours do not stack them. */
export const KNOWLEDGE_GRAPH_LABEL_POSITIONS = ['bottom', 'top', 'right', 'left'] as const;
export type KnowledgeGraphLabelPosition = typeof KNOWLEDGE_GRAPH_LABEL_POSITIONS[number];
/**
 * Width in `em` past which a name is not drawn on the canvas: it would cover
 * several neighbouring markers. Narrower canvases have closer nodes.
 */
const KNOWLEDGE_GRAPH_LONG_LABEL_EM: Record<KnowledgeGraphLayoutMode, number> = { wide: 12, compact: 10, narrow: 8 };
const WIDE_CHARACTER_RE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

export interface NetworkPrefs {
  graphMode: 'cooccurrence' | 'semantic';
  shown: TagCategory[];
  minWeight: number;
  maxTags: number;
  neighborhoodMode: boolean;
  hideIsolates: boolean;
  /** Name only the most frequently used tags instead of every tag. */
  reduceLabels: boolean;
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
    reduceLabels: stored.reduceLabels === true,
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

/** A large graph starts with the connected core named only, like it starts with isolates hidden. */
export function shouldAutoReduceKnowledgeLabels(tagCount: number): boolean {
  return tagCount > KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD;
}

/**
 * Whether names are cut down to the important set. The setting is the user's
 * choice; the automatic large-graph reduction applies until "show all names"
 * overrides it. Small graphs always name everything.
 */
export function effectiveLabelReduction(options: {
  reduceLabels: boolean;
  autoReduceLabels: boolean;
  tagCount: number;
}): boolean {
  return options.autoReduceLabels
    || (options.reduceLabels && options.tagCount > KNOWLEDGE_GRAPH_FULL_LABEL_LIMIT);
}

/** Estimated width of a name in `em`: fullwidth characters count 1, everything else 0.55. */
export function knowledgeLabelWidthEm(label: string): number {
  let width = 0;
  for (const character of label) width += WIDE_CHARACTER_RE.test(character) ? 1 : 0.55;
  return width;
}

/** A name this long is read on hover or after selection instead of being drawn over its neighbours. */
export function isLongKnowledgeLabel(label: string, layoutMode: KnowledgeGraphLayoutMode): boolean {
  return knowledgeLabelWidthEm(label) > KNOWLEDGE_GRAPH_LONG_LABEL_EM[layoutMode];
}

export function staggeredKnowledgeLabelPosition(index: number): KnowledgeGraphLabelPosition {
  return KNOWLEDGE_GRAPH_LABEL_POSITIONS[index % KNOWLEDGE_GRAPH_LABEL_POSITIONS.length];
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
