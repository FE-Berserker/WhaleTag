import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTheme } from '@mui/material/styles';
import type { TFunction } from 'i18next';
import type { DirEntry } from '../../../shared/ipc-types';
import { buildKnowledgeNetwork, buildSemanticKnowledgeNetwork, projectKnowledgeNetwork } from '-/domain/knowledge-network';
import { buildKnowledgeNetworkOption, clampKnowledgeGraphZoom } from './chartOptions';

const entries = [
  ['A', ['x', 'y']],
  ['B', ['x', 'y']],
  ['C', ['x', 'z']],
  ['D', ['q']],
] as const;

const graphEntries: DirEntry[] = entries.map(([name]) => ({
  name: `${name}.txt`,
  path: `/root/${name}.txt`,
  isDirectory: false,
  isFile: true,
  size: 1,
  extension: 'txt',
  modified: '2026-01-01T00:00:00.000Z',
}));
const tagsByName = new Map(entries.map(([name, tags]) => [`/root/${name}.txt`, [...tags]]));
const t = ((key: string) => key) as TFunction;

function optionFor(selectedNodeId: string | null = null) {
  return buildKnowledgeNetworkOption({
    network: buildKnowledgeNetwork(graphEntries, tagsByName, { maxTags: 20 }),
    selectedNodeId,
    selectedEdgeId: null,
    tagColors: { x: '#123456' },
    groups: [],
    theme: createTheme(),
    t,
  });
}

describe('knowledge network chart options', () => {
  it('uses the actual co-occurrence weight for edge width and tag color for nodes', () => {
    const option = optionFor();
    const series = option.series[0];
    const xy = series.links.find((edge) => edge.id === 'cooccurrence:tag%3Ax->tag%3Ay');
    const xz = series.links.find((edge) => edge.id === 'cooccurrence:tag%3Ax->tag%3Az');
    assert.ok(xy && xz);
    assert.equal(xy.weight, 2);
    assert.equal(xz.weight, 1);
    assert.ok(Number(xy.lineStyle.width) > Number(xz.lineStyle.width));
    assert.equal(series.data.find((node) => node.id === 'tag:x')?.itemStyle.color, '#123456');
  });

  it('dims non-neighbors without removing them from the chart', () => {
    const option = optionFor('tag:x');
    const series = option.series[0];
    assert.equal(series.data.length, 4, 'focus never changes the graph node universe');
    assert.equal(series.data.find((node) => node.id === 'tag:y')?.itemStyle.opacity, 0.96);
    assert.equal(series.data.find((node) => node.id === 'tag:q')?.itemStyle.opacity, 0.12);
    assert.ok(series.links.every((edge) => Number(edge.lineStyle.opacity) > 0));
  });

  it('renders expanded entries as a separate dashed assignment relation', () => {
    const network = buildKnowledgeNetwork(graphEntries, tagsByName, { expandedTag: 'y' });
    const option = buildKnowledgeNetworkOption({
      network,
      selectedNodeId: null,
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
    });
    const assignment = option.series[0].links.find((edge) => edge.kind === 'assignment');
    assert.ok(assignment);
    assert.equal(assignment.lineStyle.type, 'dashed');
    assert.equal(network.nodes.filter((node) => node.kind === 'file').length, 2);
    const file = option.series[0].data.find((node) => node.kind === 'file');
    assert.ok(file);
    assert.ok(file.symbol.startsWith('path://'), 'expanded files use a document silhouette, not a square');
    assert.deepEqual(file.symbolSize, [28, 34]);
    assert.equal(file.label.position, 'bottom', 'file names form a readable caption under the document');
    assert.equal(file.label.textBorderWidth, 3, 'a paper-colored halo keeps captions clear over edges');
    assert.notEqual(file.itemStyle.color, file.itemStyle.borderColor, 'a pale fill and stronger outline give the document depth');
    const formatter = option.tooltip.formatter as (params: unknown) => string;
    assert.equal(formatter({ data: assignment }), 'kgAssignedEntry');
  });

  it('treats brace characters in tag names as literal data and enables aria', () => {
    const braceEntry = graphEntries[0];
    const network = buildKnowledgeNetwork([braceEntry], new Map([[braceEntry.path, ['plan{c}']]]));
    const option = buildKnowledgeNetworkOption({
      network,
      selectedNodeId: null,
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
    });
    const node = option.series[0].data[0];
    assert.equal(node.name, 'plan{c}');
    assert.equal(node.label.formatter, '{b}');
    assert.equal(option.aria.enabled, true);
    assert.equal(option.aria.decal.show, false);
  });

  it('uses AntV worker coordinates instead of a circle or main-thread force solve', () => {
    const manyEntries = Array.from({ length: 121 }, (_, index) => ({
      ...graphEntries[0],
      name: `tagged-${index}.txt`,
      path: `/root/tagged-${index}.txt`,
    }));
    const network = buildKnowledgeNetwork(
      manyEntries,
      new Map(manyEntries.map((entry, index) => [
        entry.path,
        index < 2 ? ['core-x', 'core-y'] : [`tag-${index}`],
      ])),
      { maxTags: 200 }
    );
    const positions = Object.fromEntries(network.nodes.map((node, index) => [node.id, { x: index * 40, y: (index % 11) * 40 }]));
    const option = buildKnowledgeNetworkOption({
      network,
      selectedNodeId: null,
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
      positions,
      reduceLabels: true,
   });
    assert.equal(optionFor().series[0].layout, 'force');
    assert.equal(option.series[0].layout, 'none');
    assert.equal(option.series[0].draggable, false, 'controlled AntV positions must not snap back after dragging');
    assert.equal(option.animation, false);
    const coordinates = option.series[0].data.map((node) => [node.x, node.y]);
    assert.ok(coordinates.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
    assert.equal(new Set(coordinates.map((point) => JSON.stringify(point))).size, 121);
    assert.deepEqual([option.series[0].data[0].x, option.series[0].data[0].y], [0, 0]);
    const core = option.series[0].data.find((node) => node.id === 'tag:core-x');
    const isolate = option.series[0].data.find((node) => node.id === 'tag:tag-10');
    assert.ok(core && Number(core.symbolSize) >= 8, 'the connected core remains prominent');
    assert.equal(core.label.show, true, 'a sparse large graph still names its connected core');
    assert.equal(isolate?.symbolSize, 3.5, 'isolate markers cannot overlap as full-size circles');
    assert.equal(isolate?.itemStyle.opacity, 0.32);
    assert.equal(isolate?.label.show, false);
  });

  it('names every tag of a medium graph, reducing to twelve stable labels only on request', () => {
    const manyEntries = Array.from({ length: 121 }, (_, index) => ({
      ...graphEntries[0],
      name: `label-${index}.txt`,
      path: `/root/label-${index}.txt`,
    }));
    const tags = new Map(manyEntries.map((entry, index) => [entry.path, [`tag-${index}`]]));
    const mediumNetwork = buildKnowledgeNetwork(manyEntries.slice(0, 40), new Map([...tags].slice(0, 40)), { maxTags: 100 });
    const mediumOption = (reduceLabels: boolean) => buildKnowledgeNetworkOption({
      network: mediumNetwork,
      selectedNodeId: null,
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
      reduceLabels,
    });
    assert.equal(mediumNetwork.nodes.length, 40);
    assert.ok(mediumOption(false).series[0].data.every((node) => node.label.show), 'a medium graph names every tag by default');
    assert.equal(mediumOption(true).series[0].data.filter((node) => node.label.show).length, 12);

    const largeNetwork = buildKnowledgeNetwork(manyEntries, tags, { maxTags: 200 });
    const largeOption = (reduceLabels: boolean) => buildKnowledgeNetworkOption({
      network: largeNetwork,
      selectedNodeId: null,
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
      reduceLabels,
    });
    const large = largeOption(true);
    assert.equal(large.series[0].data.filter((node) => node.label.show).length, 0, 'a reduced large graph leaves its isolates unnamed');
    assert.equal(large.series[0].emphasis.label.show, true);
    assert.ok(
      largeOption(false).series[0].data.every((node) => node.label.show),
      '"show all names" names every tag of a large graph'
    );

    const selected = buildKnowledgeNetworkOption({
      network: largeNetwork,
      selectedNodeId: 'tag:tag-42',
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
      reduceLabels: true,
    });
    assert.deepEqual(
      selected.series[0].data.filter((node) => node.label.show).map((node) => node.id),
      ['tag:tag-42']
    );
  });

  it('hides overlong names until their node is selected and spreads short names around the nodes', () => {
    const longEntries = [0, 1, 2, 3].map((index) => ({
      ...graphEntries[0],
      name: `long-${index}.txt`,
      path: `/root/long-${index}.txt`,
    }));
    const names = ['作者:乔治奥威尔(George Orwell)', '作者:金田一全集', '音乐', '爵士乐手与作曲家全集录音目录一九零零年至二零零零年'];
    const network = buildKnowledgeNetwork(longEntries, new Map(longEntries.map((entry, index) => [entry.path, [names[index], 'shared']])), { maxTags: 20 });
    const optionForSelection = (selectedNodeId: string | null, layoutMode: 'wide' | 'narrow' = 'wide') => buildKnowledgeNetworkOption({
      network,
      selectedNodeId,
      selectedEdgeId: null,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
      layoutMode,
    });
    const labelOf = (option: ReturnType<typeof buildKnowledgeNetworkOption>, name: string) =>
      option.series[0].data.find((node) => node.name === name)?.label;
    assert.equal(labelOf(optionForSelection(null), '作者:乔治奥威尔(George Orwell)')?.show, false, 'an overlong name waits for a hover');
    assert.equal(labelOf(optionForSelection(null), '作者:金田一全集')?.show, true);
    assert.equal(labelOf(optionForSelection('tag:作者:乔治奥威尔(George Orwell)'), '作者:乔治奥威尔(George Orwell)')?.show, true, 'a selected node is always named');
    assert.equal(labelOf(optionForSelection(null, 'narrow'), '作者:金田一全集')?.show, true);
    assert.equal(labelOf(optionForSelection(null, 'narrow'), names[3])?.show, false, 'a narrow canvas tolerates less');
    assert.deepEqual(
      optionForSelection(null).series[0].data.slice(0, 4).map((node) => node.label.position),
      ['bottom', 'top', 'right', 'left'],
      'neighbouring names start on different sides instead of stacking underneath'
    );
  });

  it('clamps relative zoom controls at the same limits as wheel roaming', () => {
    assert.equal(clampKnowledgeGraphZoom(1, 1.5), 1.5);
    assert.equal(clampKnowledgeGraphZoom(0.36, 0.6), 0.3);
    assert.equal(clampKnowledgeGraphZoom(0.3, 0.6), 0.3);
    assert.equal(clampKnowledgeGraphZoom(2.5, 1.5), 3);
    assert.equal(clampKnowledgeGraphZoom(3, 1.5), 3);
    assert.equal(clampKnowledgeGraphZoom(Number.NaN, 1), 1);
  });

  it('labels both endpoints of a selected edge even in a large graph', () => {
    const manyEntries = Array.from({ length: 121 }, (_, index) => ({
      ...graphEntries[0],
      name: `edge-label-${index}.txt`,
      path: `/root/edge-label-${index}.txt`,
    }));
    const tags = new Map(manyEntries.map((entry, index) => [entry.path, [`tag-${index}`]]));
    tags.set(manyEntries[0].path, ['tag-0', 'shared']);
    tags.set(manyEntries[1].path, ['tag-1', 'shared']);
    const network = buildKnowledgeNetwork(manyEntries, tags, { maxTags: 200 });
    const edge = network.edges.find((candidate) =>
      candidate.kind === 'cooccurrence' &&
      [candidate.source, candidate.target].includes('tag:tag-0') &&
      [candidate.source, candidate.target].includes('tag:shared')
    );
    assert.ok(edge);
    const option = buildKnowledgeNetworkOption({
      network,
      selectedNodeId: null,
      selectedEdgeId: edge.id,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
      reduceLabels: true,
    });
    const visible = new Set(option.series[0].data.filter((node) => node.label.show).map((node) => node.id));
    assert.ok(visible.has('tag:tag-0'));
    assert.ok(visible.has('tag:shared'));
    assert.ok(!visible.has('tag:tag-50'));
  });

  it('keeps every node readable in an automatically projected local neighborhood', () => {
    const source = buildKnowledgeNetwork(graphEntries, tagsByName, { maxTags: 20 });
    const network = projectKnowledgeNetwork(source, { focusNodeId: 'tag:x' });
    const edge = network.edges.find((candidate) => candidate.id === 'cooccurrence:tag%3Ax->tag%3Ay');
    assert.ok(edge);
    const option = buildKnowledgeNetworkOption({
      network,
      selectedNodeId: null,
      selectedEdgeId: edge.id,
      localFocus: true,
      tagColors: {},
      groups: [],
      theme: createTheme(),
      t,
    });
    assert.equal(network.nodes.length, 3);
    assert.ok(option.series[0].data.every((node) => node.itemStyle.opacity === 0.96));
    assert.ok(option.series[0].data.every((node) => node.label.show === true));
  });

  it('renders directed semantic arrows, symmetric links, parallel curves, and safe tooltips', () => {
    const network = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(graphEntries, tagsByName), [
      { id: 'r1', source: { kind: 'tag', tag: '<Music>' }, target: { kind: 'tag', tag: 'Classical' }, type: 'broader', createdAt: 'now', updatedAt: 'now' },
      { id: 'r2', source: { kind: 'tag', tag: 'Classical' }, target: { kind: 'tag', tag: '<Music>' }, type: 'references', createdAt: 'now', updatedAt: 'now' },
      { id: 'r3', source: { kind: 'tag', tag: '<Music>' }, target: { kind: 'tag', tag: 'Classical' }, type: 'related', createdAt: 'now', updatedAt: 'now' },
    ]);
    const option = buildKnowledgeNetworkOption({
      network, selectedNodeId: null, selectedEdgeId: null, tagColors: {}, groups: [], theme: createTheme(), t,
    });
    const links = option.series[0].links;
    assert.deepEqual(links.find((edge) => edge.relationType === 'broader')?.symbol, ['none', 'arrow']);
    assert.equal(links.find((edge) => edge.relationType === 'related')?.symbol, undefined);
    assert.equal(links.find((edge) => edge.relationType === 'references')?.lineStyle.type, 'dotted');
    assert.equal(new Set(links.map((edge) => edge.lineStyle.curveness)).size, 3);
    const formatter = option.tooltip.formatter as (params: unknown) => string;
    const tooltip = formatter({ data: links[0] });
    assert.ok(tooltip.includes('&lt;Music&gt;'));
    assert.ok(!tooltip.includes('<Music>'));
  });

  it('names file and directory endpoints in a small mixed graph without selection', () => {
    const network = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(graphEntries, tagsByName), [
      { id: 'r1', source: { kind: 'tag', tag: 'Music' }, target: { kind: 'file', path: 'assets/score.txt' }, type: 'references', createdAt: 'now', updatedAt: 'now' },
      { id: 'r2', source: { kind: 'file', path: 'assets/score.txt' }, target: { kind: 'directory', path: 'collections/classical' }, type: 'part-of', createdAt: 'now', updatedAt: 'now' },
    ]);
    const option = buildKnowledgeNetworkOption({
      network, selectedNodeId: null, selectedEdgeId: null, tagColors: {}, groups: [], theme: createTheme(), t,
    });
    const labels = new Map(option.series[0].data.map((node) => [node.kind, node.label.show] as const));
    assert.deepEqual(labels, new Map([['tag', true], ['file', true], ['directory', true]]));
    const missing = buildSemanticKnowledgeNetwork(buildKnowledgeNetwork(graphEntries, tagsByName), [
      { id: 'r1', source: { kind: 'tag', tag: 'Music' }, target: { kind: 'file', path: 'assets/score.txt' }, type: 'references', createdAt: 'now', updatedAt: 'now' },
      { id: 'r2', source: { kind: 'file', path: 'assets/score.txt' }, target: { kind: 'directory', path: 'collections/classical' }, type: 'part-of', createdAt: 'now', updatedAt: 'now' },
    ], [{ path: 'assets/score.txt', status: 'missing' }]);
    const missingOption = buildKnowledgeNetworkOption({
      network: missing, selectedNodeId: null, selectedEdgeId: null, tagColors: {}, groups: [], theme: createTheme(), t,
    });
    assert.equal(missingOption.series[0].data.find((node) => node.kind === 'file')?.itemStyle.borderType, 'dashed');
    assert.ok(missingOption.series[0].links.every((edge) => edge.lineStyle.type === 'dashed'),
      'both edges touching the missing file must look explicitly unavailable');
  });
});
