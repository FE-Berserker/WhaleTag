import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DirEntry } from '../../shared/ipc-types';
import {
  buildKnowledgeNetwork,
  buildSemanticKnowledgeNetwork,
  entriesForKnowledgeEdge,
  entriesForKnowledgeTag,
  getKnowledgeNeighborhood,
  projectKnowledgeNetwork,
  type KnowledgeNetworkEdge,
} from './knowledge-network';

const tag = (tag: string) => ({ kind: 'tag', tag }) as const;

describe('buildSemanticKnowledgeNetwork', () => {
  const relations = [
    { id: 'rel_1', source: tag('Music'), target: tag('Classical'), type: 'broader' as const, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    { id: 'rel_2', source: tag('Classical'), target: tag('Score'), type: 'references' as const, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    { id: 'rel_3', source: tag('Music'), target: tag('Score'), type: 'related' as const, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  ];

  it('keeps authored directions, unique ids, and location-wide missing tags', () => {
    const network = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(entries, xyzTags), relations);
    assert.deepEqual(network.nodes.map((node) => [node.label, node.count]), [
      ['Classical', 0], ['Music', 0], ['Score', 0],
    ]);
    assert.equal(new Set(network.edges.map((edge) => edge.id)).size, 3);
    assert.deepEqual(network.edges.map((edge) => [edge.source, edge.target, edge.directed]), [
      ['tag:Music', 'tag:Classical', true],
      ['tag:Classical', 'tag:Score', true],
      ['tag:Music', 'tag:Score', false],
    ]);
    assert.equal(network.edges.every((edge) => edge.kind === 'semantic'), true);
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, network.edges[0]), []);
  });

  it('reuses known tag counts and supports incoming/outgoing neighborhoods', () => {
    const base = buildKnowledgeNetwork(entries, xyzTags);
    const network = buildSemanticKnowledgeNetwork(base, [{ ...relations[0], source: tag('x'), target: tag('y') }]);
    assert.deepEqual(network.nodes.map((node) => [node.label, node.count]), [['x', 3], ['y', 2]]);
    const neighborhood = getKnowledgeNeighborhood(network, 'tag:y');
    assert.equal(neighborhood.nodes.length, 2);
    assert.equal(neighborhood.edges[0].source, 'tag:x');
  });

  it('uses independent entry counts when a co-occurrence filter omitted the tag', () => {
    const emptyBase = buildKnowledgeNetwork([], new Map());
    const network = buildSemanticKnowledgeNetwork(
      emptyBase,
      [{ ...relations[0], source: tag('x'), target: tag('y') }],
      [],
      '',
      new Map([['x', 3], ['y', 2]])
    );
    assert.deepEqual(network.nodes.map((node) => [node.label, node.count]), [['x', 3], ['y', 2]]);
  });

  it('caps pathological semantic layouts and reports every omitted statement', () => {
    const many = Array.from({ length: 4000 }, (_, index) => ({
      ...relations[0], id: `bulk-${index}`, source: tag(`source-${index}`), target: tag(`target-${index}`),
    }));
    const network = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(entries, xyzTags), many);
    assert.equal(network.nodes.length, 1000);
    assert.equal(network.edges.length, 500);
    assert.equal(network.totalTagCount, 8000);
    assert.equal(network.hiddenTagCount, 7000);
    assert.equal(network.hiddenEdgeCount, 3500);
  });

  it('projects mixed relative path endpoints and preserves missing nodes for relinking', () => {
    const network = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(entries, xyzTags), [
      { ...relations[0], source: tag('Research'), target: { kind: 'file', path: 'sub/missing.txt' } },
      { ...relations[1], source: { kind: 'file', path: 'sub/missing.txt' }, target: { kind: 'directory', path: 'assets' } },
    ], [{ path: 'sub/missing.txt', status: 'missing' }, { path: 'assets', status: 'directory' }], 'C:\\root');
    const missing = network.nodes.find((node) => node.kind === 'file');
    const folder = network.nodes.find((node) => node.kind === 'directory');
    assert.equal(missing?.id, 'file:C:\\root\\sub\\missing.txt');
    assert.equal(missing?.label, 'missing.txt');
    assert.equal(missing?.relativePath, 'sub/missing.txt');
    assert.equal(missing?.missing, true);
    assert.equal(folder?.id, 'directory:C:\\root\\assets');
    assert.equal(folder?.missing, false);
    assert.equal(network.edges.length, 2);
  });

  it('treats an external file/directory type change as unavailable for reveal', () => {
    const network = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(entries, xyzTags), [
      { ...relations[0], target: { kind: 'file', path: 'assets' } },
    ], [{ path: 'assets', status: 'directory' }], 'C:\\root');
    assert.equal(network.nodes.find((node) => node.kind === 'file')?.missing, true);
  });
});

function entry(path: string, isDirectory = false): DirEntry {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return {
    name,
    path,
    isDirectory,
    isFile: !isDirectory,
    size: isDirectory ? 0 : 1,
    modified: '2026-12-24T00:00:00.000Z',
    extension: !isDirectory && dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
  };
}

const A = entry('C:\\root\\A.txt');
const B = entry('C:\\root\\B.txt');
const C = entry('C:\\root\\C.txt');
const entries = [A, B, C];
const xyzTags = new Map<string, readonly string[]>([
  [A.path, ['x', 'y']],
  [B.path, ['x', 'y']],
  [C.path, ['x', 'z']],
]);

function cooccurrenceWeight(
  network: ReturnType<typeof buildKnowledgeNetwork>,
  left: string,
  right: string
): number {
  return (
    network.edges.find(
      (edge) =>
        edge.kind === 'cooccurrence' &&
        ((edge.source === `tag:${left}` && edge.target === `tag:${right}`) ||
          (edge.source === `tag:${right}` && edge.target === `tag:${left}`))
    )?.weight ?? 0
  );
}

describe('buildKnowledgeNetwork', () => {
  it('builds 10,000 entries into 1,000 tags and 3,000 co-occurrence edges', (context) => {
    const stressEntries = Array.from({ length: 10_000 }, (_, index) => entry(`C:\\stress\\${index}.txt`));
    const stressTags = new Map<string, readonly string[]>();
    for (let index = 0; index < stressEntries.length; index += 1) {
      const tag = index % 1000;
      const offset = [1, 7, 23][Math.floor(index / 1000) % 3];
      stressTags.set(stressEntries[index].path, [
        `tag-${tag}`,
        `tag-${(tag + offset) % 1000}`,
      ]);
    }
    const started = performance.now();
    const network = buildKnowledgeNetwork(stressEntries, stressTags, { maxTags: 0 });
    context.diagnostic(`10k-entry graph model: ${(performance.now() - started).toFixed(1)}ms`);
    assert.equal(network.totalEntryCount, 10_000);
    assert.equal(network.nodes.length, 1000);
    assert.equal(network.edges.length, 3000);
    assert.equal(network.hiddenTagCount, 0);
    assert.equal(network.hiddenEdgeCount, 0);
  });

  it('builds the A{x,y} B{x,y} C{x,z} matrix without zero-weight edges', () => {
    const network = buildKnowledgeNetwork(entries, xyzTags);

    assert.deepEqual(
      network.nodes.map((node) => [node.tag, node.count]),
      [
        ['x', 3],
        ['y', 2],
        ['z', 1],
      ]
    );
    assert.equal(cooccurrenceWeight(network, 'x', 'y'), 2);
    assert.equal(cooccurrenceWeight(network, 'x', 'z'), 1);
    assert.equal(cooccurrenceWeight(network, 'y', 'z'), 0);
    assert.equal(network.edges.length, 2);
    assert.equal(network.totalEntryCount, 3);
    assert.equal(network.totalTagCount, 3);
    assert.equal(network.hiddenTagCount, 0);
    assert.equal(network.hiddenEdgeCount, 0);
  });

  it('trims tags, collapses per-entry duplicates, and ignores blanks', () => {
    const network = buildKnowledgeNetwork(
      [A, B],
      new Map([
        [A.path, [' x ', 'x', '', '  ', ' y ', 'y']],
        [B.path, ['x', ' y']],
      ])
    );

    assert.deepEqual(network.nodes.map((node) => [node.tag, node.count]), [
      ['x', 2],
      ['y', 2],
    ]);
    assert.equal(network.edges.length, 1);
    assert.equal(network.edges[0].weight, 2);
    assert.equal(network.totalTagCount, 2);
  });

  it('excludes categories before counting, limiting, and expanding', () => {
    const network = buildKnowledgeNetwork(
      [A, B],
      new Map([
        [A.path, ['work', 'in-progress', '3star']],
        [B.path, ['work', 'in-progress']],
      ]),
      { exclude: ['workflow', 'rating'], expandedTag: 'in-progress' }
    );

    assert.deepEqual(network.nodes, [
      { id: 'tag:work', kind: 'tag', label: 'work', count: 2, tag: 'work', category: 'plain' },
    ]);
    assert.deepEqual(network.edges, []);
    assert.equal(network.totalTagCount, 1);
    assert.equal(network.hiddenTagCount, 0);
  });

  it('reports tags hidden by maxTags and gives non-positive values a 1,000-tag safety cap', () => {
    const manyEntries = Array.from({ length: 81 }, (_, index) => entry(`C:\\root\\${index}.txt`));
    const manyTags = new Map(
      manyEntries.map((item, index) => [item.path, [`tag-${String(index).padStart(2, '0')}`]])
    );

    const limited = buildKnowledgeNetwork(manyEntries, manyTags, { maxTags: 2 });
    assert.equal(limited.nodes.length, 2);
    assert.equal(limited.totalTagCount, 81);
    assert.equal(limited.hiddenTagCount, 79);

    const defaultLimited = buildKnowledgeNetwork(manyEntries, manyTags);
    assert.equal(defaultLimited.nodes.length, 80);
    assert.equal(defaultLimited.hiddenTagCount, 1);

    const unlimited = buildKnowledgeNetwork(manyEntries, manyTags, { maxTags: 0 });
    assert.equal(unlimited.nodes.length, 81);
    assert.equal(unlimited.hiddenTagCount, 0);

    const overCapEntries = Array.from({ length: 1001 }, (_, index) => entry(`C:\\cap\\${index}.txt`));
    const overCapTags = new Map(overCapEntries.map((item, index) => [item.path, [`cap-${index}`]]));
    const capped = buildKnowledgeNetwork(overCapEntries, overCapTags, { maxTags: 0 });
    assert.equal(capped.nodes.length, 1000);
    assert.equal(capped.hiddenTagCount, 1);
  });

  it('bounds dense pair scans and expanded entry nodes explicitly', () => {
    const dense = entry('C:\\root\\dense.txt');
    const denseTags = new Map([[dense.path, Array.from({ length: 317 }, (_, index) => `dense-${index}`)]]);
    const truncated = buildKnowledgeNetwork([dense], denseTags, { maxTags: 0, minWeight: 2 });
    assert.equal(truncated.edgeScanTruncated, true);
    assert.equal(truncated.hiddenEdgeCount, 50_000);

    const manyEntries = Array.from({ length: 201 }, (_, index) => entry(`C:\\expand\\${index}.txt`));
    const manyTags = new Map(manyEntries.map((item) => [item.path, ['x']]));
    const expanded = buildKnowledgeNetwork(manyEntries, manyTags, { expandedTag: 'x' });
    assert.equal(expanded.nodes.length, 201);
    assert.equal(expanded.edges.length, 200);
    assert.equal(expanded.hiddenFileCount, 1);
  });

  it('cuts a truncated pair scan at the same place whatever order the listing arrived in', () => {
    // Each entry contributes 200·199/2 = 19 900 pairs, so the third entry always hits the 50 000 budget.
    const shared = Array.from({ length: 200 }, (_, index) => `t${String(index).padStart(3, '0')}`);
    const alone = Array.from({ length: 200 }, (_, index) => `s${String(index).padStart(3, '0')}`);
    const a = entry('C:\\root\\a.txt');
    const b = entry('C:\\root\\b.txt');
    const c = entry('C:\\root\\c.txt');
    const tags = new Map([[a.path, shared], [b.path, shared], [c.path, alone]]);
    const forward = buildKnowledgeNetwork([a, b, c], tags, { maxTags: 0 });
    const shuffled = buildKnowledgeNetwork([c, a, b], tags, { maxTags: 0 });
    assert.equal(forward.edgeScanTruncated, true);
    assert.equal(shuffled.edgeScanTruncated, true);
    assert.deepEqual(shuffled.edges, forward.edges);
    // Path order scans a and b in full, so their shared pairs reach the real weight of 2 …
    assert.equal(cooccurrenceWeight(forward, 't000', 't001'), 2);
    // … while the entry that straddles the budget only contributes its first 10 200 pairs (all weight 1).
    assert.equal(cooccurrenceWeight(forward, 's000', 's199'), 1);
    assert.equal(cooccurrenceWeight(forward, 's100', 's101'), 0);
    assert.equal(forward.edges.filter((edge) => edge.source.startsWith('tag:s')).length, 10_200);
    assert.equal(forward.edges.length, 19_900 + 10_200);
  });

  it('filters co-occurrence edges by minWeight and reports them as hidden', () => {
    const network = buildKnowledgeNetwork(entries, xyzTags, { minWeight: 2 });
    assert.equal(network.edges.length, 1);
    assert.equal(cooccurrenceWeight(network, 'x', 'y'), 2);
    assert.equal(network.hiddenEdgeCount, 1);
    assert.deepEqual(network.nodes.map((node) => node.tag), ['x', 'y', 'z']);
  });

  it('caps both endpoints of every undirected edge and reports trimmed edges', () => {
    const fourEntries = [A, B, C, entry('C:\\root\\D.txt')];
    const completeTags = new Map<string, readonly string[]>([
      [A.path, ['x', 'y', 'z']],
      [B.path, ['x', 'y', 'z']],
      [C.path, ['x', 'w']],
      [fourEntries[3].path, ['y', 'w']],
    ]);
    // Add z-w so all four tags have co-occurrence candidates.
    completeTags.set(C.path, ['x', 'w', 'z']);

    const network = buildKnowledgeNetwork(fourEntries, completeTags, { maxEdgesPerTag: 1 });
    const degree = new Map<string, number>();
    for (const edge of network.edges) {
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
      assert.ok(edge.weight >= 1);
      assert.notEqual(edge.source, edge.target);
    }
    for (const value of degree.values()) assert.ok(value <= 1);
    assert.equal(network.edges.length, 2);
    assert.equal(network.hiddenEdgeCount, 4);
    assert.deepEqual(
      network.edges.map((edge) => edge.id),
      ['cooccurrence:tag%3Ax->tag%3Az', 'cooccurrence:tag%3Ay->tag%3Aw']
    );
  });

  it('adds file and directory nodes with tag-to-entry assignment edges only when expanded', () => {
    const directory = entry('C:\\root\\folder', true);
    const untagged = entry('C:\\root\\untagged.txt');
    const network = buildKnowledgeNetwork(
      [A, directory, C, untagged],
      new Map<string, readonly string[]>([
        [A.path, ['x', 'y']],
        [directory.path, [' x ', 'x']],
        [C.path, ['y']],
      ]),
      { expandedTag: ' x ' }
    );

    const fileNode = network.nodes.find((node) => node.id === `file:${A.path}`);
    const directoryNode = network.nodes.find((node) => node.id === `directory:${directory.path}`);
    assert.deepEqual(fileNode, {
      id: `file:${A.path}`,
      kind: 'file',
      label: 'A.txt',
      count: 1,
      path: A.path,
    });
    assert.deepEqual(directoryNode, {
      id: `directory:${directory.path}`,
      kind: 'directory',
      label: 'folder',
      count: 1,
      path: directory.path,
    });
    const assignments = network.edges.filter((edge) => edge.kind === 'assignment');
    assert.equal(assignments.length, 2);
    assert.ok(assignments.every((edge) => edge.source === 'tag:x' && edge.weight === 1));
    assert.equal(network.totalEntryCount, 4);
    assert.equal(network.hiddenEdgeCount, 0);

    const collapsed = buildKnowledgeNetwork([A], new Map([[A.path, ['x']]]));
    assert.equal(collapsed.nodes.length, 1);
    assert.equal(collapsed.edges.length, 0);
  });

  it('uses deterministic node and weight-descending edge ordering with stable ties', () => {
    const network = buildKnowledgeNetwork(entries, xyzTags);
    const reversed = buildKnowledgeNetwork([...entries].reverse(), new Map([...xyzTags].reverse()));
    assert.deepEqual(reversed, network);
    assert.deepEqual(
      network.edges.map((edge) => [edge.weight, edge.id]),
      [
        [2, 'cooccurrence:tag%3Ax->tag%3Ay'],
        [1, 'cooccurrence:tag%3Ax->tag%3Az'],
      ]
    );
  });
});

describe('getKnowledgeNeighborhood', () => {
  it('returns the selected tag, direct neighbors, and only incident edges', () => {
    const directory = entry('C:\\root\\folder', true);
    const network = buildKnowledgeNetwork(
      [A, B, C, directory],
      new Map<string, readonly string[]>([
        ...xyzTags,
        [directory.path, ['x']],
      ]),
      { expandedTag: 'x' }
    );

    const neighborhood = getKnowledgeNeighborhood(network, 'tag:x');
    assert.deepEqual(
      neighborhood.nodes.map((node) => node.id),
      [
        'tag:x',
        'tag:y',
        'tag:z',
        `file:${A.path}`,
        `file:${B.path}`,
        `file:${C.path}`,
        `directory:${directory.path}`,
      ]
    );
    assert.equal(neighborhood.edges.length, 6);
    assert.ok(
      neighborhood.edges.every((edge) => edge.source === 'tag:x' || edge.target === 'tag:x')
    );
  });

  it('returns an empty neighborhood for an unknown id', () => {
    const network = buildKnowledgeNetwork(entries, xyzTags);
    assert.deepEqual(getKnowledgeNeighborhood(network, 'tag:missing'), { nodes: [], edges: [] });
  });
});

describe('projectKnowledgeNetwork', () => {
  const withIsolate = new Map<string, readonly string[]>([
    [A.path, ['x', 'y']],
    [B.path, ['x', 'y']],
    [C.path, ['z']],
  ]);

  it('returns the original reference when no projection is requested', () => {
    const network = buildKnowledgeNetwork(entries, withIsolate);
    assert.equal(projectKnowledgeNetwork(network), network);
  });

  it('hides isolated tags and reports them separately from focus filtering', () => {
    const network = buildKnowledgeNetwork(entries, withIsolate);
    const projected = projectKnowledgeNetwork(network, { hideIsolates: true });
    assert.deepEqual(projected.nodes.map((node) => node.id), ['tag:x', 'tag:y']);
    assert.equal(projected.edges.length, 1);
    assert.equal(projected.totalTagCount, 3);
    assert.equal(projected.hiddenTagCount, 1);
  });

  it('preserves selected or expanded isolated tags on explicit request', () => {
    const network = buildKnowledgeNetwork(entries, withIsolate);
    const projected = projectKnowledgeNetwork(network, {
      hideIsolates: true,
      preserveNodeIds: ['tag:z'],
    });
    assert.deepEqual(projected.nodes.map((node) => node.id), ['tag:x', 'tag:y', 'tag:z']);
    assert.equal(projected.hiddenTagCount, 0);
  });

  it('can combine isolate filtering with a one-hop focus', () => {
    const network = buildKnowledgeNetwork(entries, withIsolate);
    const focused = projectKnowledgeNetwork(network, {
      hideIsolates: true,
      focusNodeId: 'tag:x',
    });
    assert.deepEqual(focused.nodes.map((node) => node.id), ['tag:x', 'tag:y']);
    assert.equal(focused.edges.length, 1);
    assert.equal(focused.hiddenTagCount, 1);

    const isolatedFocus = projectKnowledgeNetwork(network, {
      hideIsolates: true,
      focusNodeId: 'tag:z',
      preserveNodeIds: ['tag:z'],
    });
    assert.deepEqual(isolatedFocus.nodes.map((node) => node.id), ['tag:z']);
    assert.deepEqual(isolatedFocus.edges, []);
  });

  it('returns an empty display for an unknown focus without corrupting metadata', () => {
    const network = buildKnowledgeNetwork(entries, withIsolate);
    const focused = projectKnowledgeNetwork(network, { focusNodeId: 'tag:missing' });
    assert.deepEqual(focused.nodes, []);
    assert.deepEqual(focused.edges, []);
    assert.equal(focused.totalEntryCount, 3);
    assert.equal(focused.totalTagCount, 3);
  });
});

describe('knowledge network entry queries', () => {
  it('finds entries for a trimmed tag and entries shared by a co-occurrence edge', () => {
    assert.deepEqual(entriesForKnowledgeTag(entries, xyzTags, ' x '), entries);
    const network = buildKnowledgeNetwork(entries, xyzTags);
    const xy = network.edges.find((edge) => edge.id === 'cooccurrence:tag%3Ax->tag%3Ay');
    const xz = network.edges.find((edge) => edge.id === 'cooccurrence:tag%3Ax->tag%3Az');
    assert.ok(xy);
    assert.ok(xz);
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, xy), [A, B]);
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, xz), [C]);

    const yz: KnowledgeNetworkEdge = {
      id: 'cooccurrence:tag%3Ay->tag%3Az',
      source: 'tag:y',
      target: 'tag:z',
      kind: 'cooccurrence',
      weight: 1,
    };
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, yz), []);
  });

  it('resolves at most one path entry for assignment edges', () => {
    const network = buildKnowledgeNetwork([A, B], xyzTags, { expandedTag: 'x' });
    const assignment = network.edges.find((edge) => edge.kind === 'assignment');
    assert.ok(assignment);
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, assignment), [A]);
    assert.deepEqual(
      entriesForKnowledgeEdge(entries, xyzTags, { ...assignment, target: 'file:C:\\missing.txt' }),
      []
    );
  });

  it('returns no entries for malformed or unknown edges and tags', () => {
    const invalid: KnowledgeNetworkEdge = {
      id: 'bad',
      source: 'file:not-a-tag',
      target: 'tag:x',
      kind: 'cooccurrence',
      weight: 1,
    };
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, invalid), []);
    assert.deepEqual(
      entriesForKnowledgeEdge(entries, xyzTags, { ...invalid, kind: 'assignment' }),
      []
    );
    assert.deepEqual(entriesForKnowledgeEdge(entries, xyzTags, null as never), []);
    assert.deepEqual(entriesForKnowledgeTag(entries, xyzTags, 'missing'), []);
    assert.deepEqual(entriesForKnowledgeTag(entries, xyzTags, ' '), []);
  });
});

describe('knowledge network invariants and bad inputs', () => {
  it('has no self-loops or duplicate ids and does not throw for empty/bad options', () => {
    assert.doesNotThrow(() => {
      const network = buildKnowledgeNetwork([A, B], new Map([[A.path, ['x', 'x', ' ']]]), {
        maxTags: Number.NaN,
        maxEdgesPerTag: Number.NaN,
        minWeight: Number.NaN,
        expandedTag: null,
      });
      assert.equal(new Set(network.nodes.map((node) => node.id)).size, network.nodes.length);
      assert.equal(new Set(network.edges.map((edge) => edge.id)).size, network.edges.length);
      assert.ok(network.edges.every((edge) => edge.source !== edge.target && edge.weight >= 1));
    });
    assert.doesNotThrow(() => buildKnowledgeNetwork([], new Map()));
    assert.deepEqual(buildKnowledgeNetwork([], new Map()), {
      nodes: [],
      edges: [],
      totalEntryCount: 0,
      totalTagCount: 0,
      hiddenTagCount: 0,
      hiddenEdgeCount: 0,
      edgeScanTruncated: false,
      hiddenFileCount: 0,
    });
  });

  it('keeps relationship ids distinct when tag names contain the separator', () => {
    const network = buildKnowledgeNetwork(
      [A, B],
      new Map([
        [A.path, ['a', 'b->tag:c']],
        [B.path, ['a->tag:b', 'c']],
      ])
    );
    assert.equal(network.edges.length, 2);
    assert.equal(new Set(network.edges.map((edge) => edge.id)).size, 2);
    assert.ok(network.edges.every((edge) => edge.id.includes('%3E')));
  });
});
