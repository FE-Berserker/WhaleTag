import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { KnowledgeNetwork, KnowledgeNetworkEdge } from '-/domain/knowledge-network';
import { automaticKnowledgeFocusNodeId, effectiveIsolateHiding, effectiveLabelReduction, isLongKnowledgeLabel, isolatedKnowledgeTagCount, knowledgeLabelWidthEm, knowledgeNetworkTopologyKey, networkEmptyReason, nextSidePanelOnSettingsClose, nextSidePanelOnSettingsToggle, normalizeNetworkPrefs, retainedNeighborhoodFocus, shouldAutoHideKnowledgeIsolates, shouldAutoReduceKnowledgeLabels, staggeredKnowledgeLabelPosition } from './networkViewState';

describe('knowledge graph side column', () => {
  it('opens the settings from a collapsed column and collapses them again', () => {
    const collapsed = { settingsOpen: false, sideTab: 'details' } as const;
    const opened = nextSidePanelOnSettingsToggle(collapsed);
    assert.deepEqual(opened, { settingsOpen: true, sideTab: 'settings' });
    assert.deepEqual(nextSidePanelOnSettingsToggle(opened), { settingsOpen: false, sideTab: 'settings' });
  });

  it('switches back to the settings from the details instead of collapsing', () => {
    const showingDetails = { settingsOpen: true, sideTab: 'details' } as const;
    const showingSettings = nextSidePanelOnSettingsToggle(showingDetails);
    assert.deepEqual(showingSettings, { settingsOpen: true, sideTab: 'settings' });
    assert.deepEqual(nextSidePanelOnSettingsToggle(showingSettings), { settingsOpen: false, sideTab: 'settings' });
  });

  it('needs only one click after an open selection was cleared and the column fell back to the default details', () => {
    const defaultDetails = { settingsOpen: true, sideTab: 'details' } as const;
    assert.deepEqual(nextSidePanelOnSettingsToggle(defaultDetails), { settingsOpen: true, sideTab: 'settings' });
  });

  it('keeps the selection available when the settings panel is closed', () => {
    assert.deepEqual(nextSidePanelOnSettingsClose({ settingsOpen: true, sideTab: 'settings' }, true), { settingsOpen: true, sideTab: 'details' });
    assert.deepEqual(nextSidePanelOnSettingsClose({ settingsOpen: true, sideTab: 'settings' }, false), { settingsOpen: false, sideTab: 'settings' });
  });
});

describe('knowledge network view state', () => {
  it('sanitizes persisted values to the available select options', () => {
    const prefs = normalizeNetworkPrefs({ minWeight: 4, maxTags: 100, neighborhoodMode: true, hideIsolates: true });
    assert.equal(prefs.minWeight, 1);
    assert.equal(prefs.maxTags, 80);
    assert.equal(prefs.neighborhoodMode, true);
    assert.equal(prefs.hideIsolates, true);
    assert.equal(normalizeNetworkPrefs({ minWeight: 5, maxTags: 150 }).minWeight, 5);
    assert.equal(normalizeNetworkPrefs({ minWeight: 5, maxTags: 150 }).maxTags, 150);
  });

  it('normalizes semantic exploration preferences without discarding an intentional empty filter', () => {
    const defaults = normalizeNetworkPrefs({});
    assert.equal(defaults.semanticRelationTypes.length, 5);
    assert.deepEqual(defaults.semanticNodeKinds, ['tag', 'file', 'directory']);
    assert.equal(defaults.semanticNeighborhoodDepth, 0);
    const valid = normalizeNetworkPrefs({
      semanticRelationTypes: ['related', 'related', 'depends-on'],
      semanticNodeKinds: ['file', 'file', 'directory'],
      semanticNeighborhoodDepth: 3,
    });
    assert.deepEqual(valid.semanticRelationTypes, ['related', 'depends-on']);
    assert.deepEqual(valid.semanticNodeKinds, ['file', 'directory']);
    assert.equal(valid.semanticNeighborhoodDepth, 3);
    const empty = normalizeNetworkPrefs({ semanticRelationTypes: [], semanticNodeKinds: [], semanticNeighborhoodDepth: 9 } as unknown as Parameters<typeof normalizeNetworkPrefs>[0]);
    assert.deepEqual(empty.semanticRelationTypes, []);
    assert.deepEqual(empty.semanticNodeKinds, []);
    assert.equal(empty.semanticNeighborhoodDepth, 0);
    const invalid = normalizeNetworkPrefs({ semanticRelationTypes: ['unknown'], semanticNodeKinds: ['unknown'] } as unknown as Parameters<typeof normalizeNetworkPrefs>[0]);
    assert.deepEqual(invalid.semanticRelationTypes, []);
    assert.deepEqual(invalid.semanticNodeKinds, []);
  });

  it('retains a neighborhood focus only for an incident selected edge', () => {
    const incident = { id: 'e', source: 'tag:x', target: 'tag:y' } as KnowledgeNetworkEdge;
    const elsewhere = { id: 'e2', source: 'tag:a', target: 'tag:b' } as KnowledgeNetworkEdge;
    assert.equal(retainedNeighborhoodFocus('tag:x', incident, true), 'tag:x');
    assert.equal(retainedNeighborhoodFocus('tag:x', elsewhere, true), null);
    assert.equal(retainedNeighborhoodFocus('tag:x', incident, false), null);
  });

  it('keeps the manual isolate pref out of the semantic graph, where no toggle can undo it', () => {
    assert.equal(effectiveIsolateHiding({ graphMode: 'cooccurrence', hideIsolates: true, autoHideIsolates: false }), true);
    assert.equal(effectiveIsolateHiding({ graphMode: 'cooccurrence', hideIsolates: false, autoHideIsolates: false }), false);
    assert.equal(effectiveIsolateHiding({ graphMode: 'semantic', hideIsolates: true, autoHideIsolates: false }), false);
    assert.equal(effectiveIsolateHiding({ graphMode: 'semantic', hideIsolates: false, autoHideIsolates: true }), true);
  });

  it('reduces labels only on request or for a large graph', () => {
    assert.equal(normalizeNetworkPrefs({}).reduceLabels, false);
    assert.equal(normalizeNetworkPrefs({ reduceLabels: true }).reduceLabels, true);
    assert.equal(normalizeNetworkPrefs({ reduceLabels: 'yes' } as unknown as Parameters<typeof normalizeNetworkPrefs>[0]).reduceLabels, false);
    assert.equal(shouldAutoReduceKnowledgeLabels(120), false);
    assert.equal(shouldAutoReduceKnowledgeLabels(121), true);
    assert.equal(effectiveLabelReduction({ reduceLabels: false, autoReduceLabels: false, tagCount: 300 }), false);
    assert.equal(effectiveLabelReduction({ reduceLabels: false, autoReduceLabels: true, tagCount: 300 }), true);
    assert.equal(effectiveLabelReduction({ reduceLabels: true, autoReduceLabels: false, tagCount: 35 }), false);
    assert.equal(effectiveLabelReduction({ reduceLabels: true, autoReduceLabels: false, tagCount: 36 }), true);
  });

  it('measures a label by the room its characters take and staggers the short ones around the node', () => {
    const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);
    near(knowledgeLabelWidthEm('作者'), 2);
    near(knowledgeLabelWidthEm('ab'), 1.1);
    near(knowledgeLabelWidthEm('作者ab'), 3.1);
    near(knowledgeLabelWidthEm('作者:金田一全集'), 7.55);
    assert.equal(isLongKnowledgeLabel('作者:金田一全集', 'wide'), false);
    assert.equal(isLongKnowledgeLabel('作者:金田一全集', 'narrow'), false);
    assert.equal(isLongKnowledgeLabel('作者:金田一全集全集', 'wide'), false);
    assert.equal(isLongKnowledgeLabel('作者:金田一全集全集', 'narrow'), true);
    assert.equal(isLongKnowledgeLabel('作者:乔治奥威尔(George Orwell)', 'wide'), true);
    assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((_, index) => staggeredKnowledgeLabelPosition(index)), ['bottom', 'top', 'right', 'left', 'bottom']);
  });

  it('names the reason the canvas is empty so the empty state can offer the matching action', () => {
    const base = { hasTaggedEntries: true, unfilteredNodeCount: 0, exploredNodeCount: 0, hideIsolates: false };
    assert.equal(networkEmptyReason({ ...base, graphMode: 'cooccurrence', hasTaggedEntries: false }), 'noTaggedEntries');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'cooccurrence' }), 'noMatchingTags');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'cooccurrence', hideIsolates: true }), 'noMatchingTags');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'cooccurrence', exploredNodeCount: 3, hideIsolates: true }), 'isolatesHidden');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'cooccurrence', exploredNodeCount: 3 }), 'noMatchingTags');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'semantic' }), 'noRelations');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'semantic', unfilteredNodeCount: 4 }), 'noMatchingRelations');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'semantic', exploredNodeCount: 4, hideIsolates: true }), 'isolatesHidden');
    assert.equal(networkEmptyReason({ ...base, graphMode: 'semantic', exploredNodeCount: 4 }), 'noMatchingRelations');
  });

  it('keys auto-fit by graph membership rather than object identity or node order', () => {
    const network: KnowledgeNetwork = {
      nodes: [
        { id: 'tag:x', kind: 'tag', label: 'x', count: 2 },
        { id: 'tag:y', kind: 'tag', label: 'y', count: 1 },
      ],
      edges: [{ id: 'tag:x|tag:y', source: 'tag:x', target: 'tag:y', kind: 'cooccurrence', weight: 1 }],
      totalEntryCount: 2,
      totalTagCount: 2,
      hiddenTagCount: 0,
      hiddenEdgeCount: 0,
      edgeScanTruncated: false,
      hiddenFileCount: 0,
    };
    const reordered = { ...network, nodes: [...network.nodes].reverse(), edges: [...network.edges] };
    assert.equal(knowledgeNetworkTopologyKey(network), knowledgeNetworkTopologyKey(reordered));
    assert.notEqual(
      knowledgeNetworkTopologyKey(network),
      knowledgeNetworkTopologyKey({ ...network, nodes: network.nodes.slice(0, 1), edges: [] })
    );
  });

  it('collapses a large mostly-isolated graph instead of drawing a meaningless ring', () => {
    const nodes = Array.from({ length: 121 }, (_, index) => ({
      id: `tag:${index}`, kind: 'tag' as const, label: String(index), count: 1,
    }));
    const network: KnowledgeNetwork = {
      nodes,
      edges: [{ id: 'e', source: 'tag:0', target: 'tag:1', kind: 'cooccurrence', weight: 2 }],
      totalEntryCount: 121,
      totalTagCount: 121,
      hiddenTagCount: 0,
      hiddenEdgeCount: 0,
      edgeScanTruncated: false,
      hiddenFileCount: 0,
    };
    assert.equal(isolatedKnowledgeTagCount(network), 119);
    assert.equal(shouldAutoHideKnowledgeIsolates(network), true);
    assert.equal(shouldAutoHideKnowledgeIsolates({ ...network, nodes: nodes.slice(0, 120) }), false);
  });

  it('focuses a large graph selection and keeps a selected edge incident to that focus', () => {
    const nodes = Array.from({ length: 121 }, (_, index) => ({
      id: `tag:${index}`, kind: 'tag' as const, label: String(index), count: 1,
    }));
    const edge: KnowledgeNetworkEdge = { id: 'e', source: 'tag:0', target: 'tag:1', kind: 'cooccurrence', weight: 2 };
    const network = { nodes, edges: [edge] } as KnowledgeNetwork;
    assert.equal(automaticKnowledgeFocusNodeId(network, null, edge), 'tag:0');
    assert.equal(automaticKnowledgeFocusNodeId(network, 'tag:1', edge), 'tag:1');
    assert.equal(automaticKnowledgeFocusNodeId(network, null, null), null);
    assert.equal(automaticKnowledgeFocusNodeId({ ...network, nodes: nodes.slice(0, 120) }, null, edge), null);
    const expandedSmallTagGraph = {
      ...network,
      nodes: [
        ...nodes.slice(0, 80),
        ...Array.from({ length: 41 }, (_, index) => ({
          id: `file:/${index}`, kind: 'file' as const, label: String(index), count: 1,
        })),
      ],
    };
    assert.equal(automaticKnowledgeFocusNodeId(expandedSmallTagGraph, null, edge), null);
  });
});
