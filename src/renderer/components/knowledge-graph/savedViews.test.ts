import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHOWN_CATEGORIES } from '-/domain/perspective-prefs';
import { SEMANTIC_RELATION_TYPES } from '-/../shared/semantic-relations';
import type { DirEntry } from '-/../shared/ipc-types';
import { buildKnowledgeNetwork } from '-/domain/knowledge-network';
import {
  createSavedKnowledgeGraphView,
  MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS,
  normalizeSavedKnowledgeGraphViews,
  knowledgeGraphCooccurrenceOptions,
  mergeImportedKnowledgeGraphViews,
  parseSavedKnowledgeGraphViewsImport,
  serializeSavedKnowledgeGraphViews,
  uniqueSavedKnowledgeGraphViewName,
  updateSavedKnowledgeGraphView,
  savedKnowledgeGraphViewsKey,
  savedKnowledgeGraphViewNameKey,
  knowledgeGraphNodeRef,
  resolveKnowledgeGraphNodeRef,
  type KnowledgeGraphViewSnapshot,
} from './savedViews';

const snapshot: KnowledgeGraphViewSnapshot = {
  prefs: {
    graphMode: 'semantic', shown: [...DEFAULT_SHOWN_CATEGORIES], minWeight: 1, maxTags: 80,
    neighborhoodMode: false, hideIsolates: true, reduceLabels: true,
    semanticRelationTypes: [...SEMANTIC_RELATION_TYPES], semanticNodeKinds: ['tag', 'file'],
    semanticNeighborhoodDepth: 2,
  },
  focusNode: { kind: 'tag', tag: 'music' },
  path: { source: { kind: 'tag', tag: 'a' }, target: { kind: 'file', path: 'score.txt' }, direction: 'directed' },
  expandedTag: null,
};

describe('saved knowledge graph views', () => {
  it('creates a trimmed immutable snapshot with timestamps', () => {
    const view = createSavedKnowledgeGraphView('  Music research  ', snapshot, 'view-1', 123);
    assert.equal(view.name, 'Music research');
    assert.equal(view.createdAt, 123);
    assert.equal(view.updatedAt, 123);
    assert.deepEqual(view.path, snapshot.path);
    assert.equal(savedKnowledgeGraphViewsKey('loc'), 'whale.kg.network.views.loc');
  });

  it('sanitizes preferences, invalid paths, duplicate ids and storage caps', () => {
    const valid = { ...createSavedKnowledgeGraphView('Valid', snapshot, 'v1', 1), prefs: { graphMode: 'semantic', semanticNeighborhoodDepth: 99 } };
    const views = normalizeSavedKnowledgeGraphViews([
      valid,
      { ...valid, name: 'duplicate id' },
      { ...valid, id: 'bad-path', name: 'Bad path', path: { sourceId: 'x', targetId: 'y', direction: 'sideways' } },
      { ...valid, id: 'empty-name', name: '   ' },
      ...Array.from({ length: 30 }, (_, index) => ({ ...valid, id: `extra-${index}`, name: `View ${index}` })),
    ]);
    assert.equal(views.length, MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS);
    assert.equal(views[0]?.name, 'Valid');
    assert.equal(views[0]?.prefs.semanticNeighborhoodDepth, 0);
    assert.equal(views[0]?.prefs.graphMode, 'semantic');
    assert.equal(views[1]?.path, null);
    assert.deepEqual(normalizeSavedKnowledgeGraphViews({ version: 1, views: [valid] }).length, 1);
    assert.deepEqual(normalizeSavedKnowledgeGraphViews({ version: 2, views: [valid] }), []);
  });

  it('persists stable endpoint refs and resolves them after a location root changes', () => {
    const node = { id: 'file:C:\\old\\docs\\a.txt', kind: 'file' as const, label: 'a.txt', count: 1, path: 'C:\\old\\docs\\a.txt' };
    const ref = knowledgeGraphNodeRef(node, 'C:\\old');
    assert.deepEqual(ref, { kind: 'file', path: 'docs/a.txt' });
    const relocated = { ...node, id: 'file:D:\\new\\docs\\a.txt', path: 'D:\\new\\docs\\a.txt' };
    const network = { nodes: [relocated], edges: [], totalEntryCount: 1, totalTagCount: 0, hiddenTagCount: 0, hiddenEdgeCount: 0, edgeScanTruncated: false, hiddenFileCount: 0 };
    assert.equal(resolveKnowledgeGraphNodeRef(ref!, network, 'D:\\new'), relocated.id);
    assert.ok(!JSON.stringify(createSavedKnowledgeGraphView('Portable', { ...snapshot, focusNode: ref }, 'v', 1)).includes('C:\\\\old'));
  });

  it('builds cooccurrence options from the saved view rather than the current draft', () => {
    const options = knowledgeGraphCooccurrenceOptions({ ...snapshot.prefs, maxTags: 0, minWeight: 3 }, 'music');
    assert.equal(options.maxTags, 0);
    assert.equal(options.minWeight, 3);
    assert.equal(options.expandedTag, 'music');
    assert.equal(options.maxEdgesPerTag, 8);
  });

  it('returns an empty collection for malformed persisted values', () => {
    assert.deepEqual(normalizeSavedKnowledgeGraphViews(null), []);
    assert.deepEqual(normalizeSavedKnowledgeGraphViews({ views: [] }), []);
    assert.deepEqual(normalizeSavedKnowledgeGraphViews([null, 3, 'bad']), []);
  });

  it('resolves a saved focus only after applying the saved tag limit and expanded tag', () => {
    const entries: DirEntry[] = Array.from({ length: 90 }, (_, index) => ({
      name: `${index}.txt`, path: `/root/${index}.txt`, isDirectory: false, isFile: true,
      size: 1, modified: '2026-01-01', extension: 'txt',
    }));
    const tags = new Map(entries.map((entry, index) => [entry.path, [`tag-${index}`]]));
    const limited = buildKnowledgeNetwork(entries, tags, knowledgeGraphCooccurrenceOptions({ ...snapshot.prefs, maxTags: 80 }, null));
    const full = buildKnowledgeNetwork(entries, tags, knowledgeGraphCooccurrenceOptions({ ...snapshot.prefs, maxTags: 0 }, null));
    const omitted = full.nodes.find((node) => !limited.nodes.some((candidate) => candidate.id === node.id) && node.kind === 'tag');
    assert.ok(omitted?.tag);
    assert.equal(resolveKnowledgeGraphNodeRef({ kind: 'tag', tag: omitted.tag }, limited), null);
    assert.equal(resolveKnowledgeGraphNodeRef({ kind: 'tag', tag: omitted.tag }, full), omitted.id);

    const one = entries[0]!;
    const expanded = buildKnowledgeNetwork([one], new Map([[one.path, ['music']]]), knowledgeGraphCooccurrenceOptions(snapshot.prefs, 'music'));
    const file = expanded.nodes.find((node) => node.kind === 'file');
    assert.equal(file?.path, one.path);
    assert.equal(resolveKnowledgeGraphNodeRef({ kind: 'file', path: '0.txt' }, expanded, '/root'), file?.id);
  });

  it('round-trips portable documents and reports invalid import entries', () => {
    const view = createSavedKnowledgeGraphView('Portable', snapshot, 'v1', 10);
    const parsed = parseSavedKnowledgeGraphViewsImport(serializeSavedKnowledgeGraphViews([view]));
    assert.deepEqual(parsed, { views: [view], skipped: 0 });
    const partlyInvalid = parseSavedKnowledgeGraphViewsImport(JSON.stringify({ version: 1, views: [view, { id: 'bad' }] }));
    assert.equal(partlyInvalid.views.length, 1);
    assert.equal(partlyInvalid.skipped, 1);
    assert.deepEqual(parseSavedKnowledgeGraphViewsImport(JSON.stringify({ version: 1, views: [{ id: 'bad' }, null] })), { views: [], skipped: 2 });
    assert.throws(() => parseSavedKnowledgeGraphViewsImport('{bad'), /Invalid/);
    assert.throws(() => parseSavedKnowledgeGraphViewsImport('{"version":2,"views":[]}'), /Unsupported/);
  });

  it('merges imports without overwriting names and enforces the shared twenty-view cap', () => {
    const existing = createSavedKnowledgeGraphView('Research', snapshot, 'existing', 1);
    const imported = [
      createSavedKnowledgeGraphView('Ｒesearch', snapshot, 'old-1', 2),
      createSavedKnowledgeGraphView('Research', snapshot, 'old-2', 3),
    ];
    const merged = mergeImportedKnowledgeGraphViews([existing], imported, ['new-1', 'new-2']);
    assert.deepEqual(merged.views.map((view) => view.name), ['Research', 'Ｒesearch (2)', 'Research (3)']);
    assert.deepEqual([merged.imported, merged.renamed, merged.skipped], [2, 2, 0]);
    assert.equal(merged.views[0]?.id, 'existing');
    assert.equal(merged.views[1]?.id, 'new-1');
    assert.equal(uniqueSavedKnowledgeGraphViewName('Other', new Set(['research'])), 'Other');
    const emojiBase = `${'a'.repeat(75)}😀xyz`;
    assert.equal(emojiBase.length, 80);
    assert.equal(uniqueSavedKnowledgeGraphViewName(emojiBase, new Set([savedKnowledgeGraphViewNameKey(emojiBase)])), `${'a'.repeat(75)} (2)`);
    const full = Array.from({ length: 20 }, (_, index) => createSavedKnowledgeGraphView(`View ${index}`, snapshot, `id-${index}`, 1));
    assert.equal(mergeImportedKnowledgeGraphViews(full, imported, ['a', 'b']).skipped, 2);
  });

  it('updates only the snapshot and timestamp while preserving identity', () => {
    const view = createSavedKnowledgeGraphView('Original', snapshot, 'stable-id', 10);
    const updated = updateSavedKnowledgeGraphView(view, { ...snapshot, expandedTag: 'music', focusNode: null }, 20);
    assert.equal(updated.id, 'stable-id');
    assert.equal(updated.name, 'Original');
    assert.equal(updated.createdAt, 10);
    assert.equal(updated.updatedAt, 20);
    assert.equal(updated.expandedTag, 'music');
    assert.equal(updated.focusNode, null);
  });

  it('counts byte-budget overflow as skipped without changing the existing collection', () => {
    const largeSnapshot: KnowledgeGraphViewSnapshot = {
      ...snapshot,
      focusNode: { kind: 'file', path: 'c'.repeat(4096) },
      path: {
        source: { kind: 'file', path: 'a'.repeat(4096) },
        target: { kind: 'file', path: 'b'.repeat(4096) },
        direction: 'directed',
      },
      expandedTag: 'x'.repeat(512),
    };
    const existing = Array.from({ length: 19 }, (_, index) => createSavedKnowledgeGraphView(`Large ${index}`, largeSnapshot, `large-${index}`, 1));
    assert.ok(serializeSavedKnowledgeGraphViews(existing).length > 200_000);
    const imported = createSavedKnowledgeGraphView('Overflow', largeSnapshot, 'old-overflow', 2);
    const merged = mergeImportedKnowledgeGraphViews(existing, [imported], ['new-overflow']);
    assert.deepEqual(merged, { views: existing, imported: 0, renamed: 0, skipped: 1 });
  });
});
