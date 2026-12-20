/**
 * `collectSearchHits` (name matches plus the ancestor chain that has to stay
 * visible) and `buildEchartsData` (tree → series data, search decoration,
 * per-folder "hide files" filter).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { EChartsFolderVizNode, FolderVizNode } from '../../domain/folderviz';
import { buildEchartsData, collectSearchHits } from './chart-data';

const ROOT = '/root';
const DOCS = '/root/Docs';
const REPORT = '/root/Docs/Report.PDF';
const PHOTOS = '/root/photos';
const JPG = '/root/photos/a.jpg';

/** A file node, shaped like the ones `buildFolderVizTree` emits. */
function leaf(name: string, path: string, size: number): FolderVizNode {
  return { name, path, isDirectory: false, size, value: size, fileCount: 1 };
}

const tree: FolderVizNode = {
  name: 'root',
  path: ROOT,
  isDirectory: true,
  size: 3000,
  value: 3000,
  fileCount: 2,
  children: [
    {
      name: 'Docs',
      path: DOCS,
      isDirectory: true,
      size: 2000,
      value: 2000,
      fileCount: 1,
      children: [leaf('Report.PDF', REPORT, 2000)],
    },
    {
      name: 'photos',
      path: PHOTOS,
      isDirectory: true,
      size: 1000,
      value: 1000,
      fileCount: 1,
      children: [leaf('a.jpg', JPG, 1000)],
    },
  ],
};

function paths(node: EChartsFolderVizNode | null): string[] {
  if (!node) return [];
  return [node.path, ...(node.children ?? []).flatMap(paths)];
}

function find(node: EChartsFolderVizNode | null, path: string): EChartsFolderVizNode | null {
  if (!node) return null;
  if (node.path === path) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, path);
    if (hit) return hit;
  }
  return null;
}

const noHits = { matches: new Set<string>(), visible: new Set<string>() };

function build(
  overrides: Partial<Parameters<typeof buildEchartsData>[0]> = {}
): EChartsFolderVizNode | null {
  return buildEchartsData({
    tree,
    vizType: 'tree',
    searchHits: noHits,
    primaryColor: '#1976d2',
    hiddenFilesInFolders: new Set(),
    ...overrides,
  });
}

describe('collectSearchHits', () => {
  it('returns empty sets for an empty query or no tree', () => {
    assert.deepEqual(collectSearchHits(tree, ''), noHits);
    assert.deepEqual(collectSearchHits(tree, '   '), noHits);
    assert.deepEqual(collectSearchHits(null, 'pdf'), noHits);
  });

  it('matches names case-insensitively and keeps the ancestor chain visible', () => {
    const hits = collectSearchHits(tree, 'pdf');
    assert.deepEqual([...hits.matches], [REPORT]);
    assert.deepEqual([...hits.visible].sort(), [DOCS, REPORT, ROOT].sort());
  });

  it('collects every name match, and nothing else when the matches are folders', () => {
    const hits = collectSearchHits(tree, 'O');
    // "root", "Docs", "Report.PDF" and "photos" all contain an "o"; only
    // "a.jpg" does not.
    assert.deepEqual([...hits.matches].sort(), [DOCS, PHOTOS, REPORT, ROOT].sort());
    assert.deepEqual(
      [...hits.visible].sort(),
      [DOCS, PHOTOS, REPORT, ROOT].sort(),
      'a matching folder does not make its other files visible'
    );
  });

  it('finds a match nested under a folder whose own name does not match', () => {
    const hits = collectSearchHits(tree, 'jpg');
    assert.deepEqual([...hits.matches], [JPG]);
    assert.deepEqual([...hits.visible].sort(), [JPG, PHOTOS, ROOT].sort());
  });
});

describe('buildEchartsData', () => {
  it('returns null without a tree or for an unknown chart type', () => {
    assert.equal(buildEchartsData({ tree: null, vizType: 'tree', searchHits: noHits, primaryColor: '#000', hiddenFilesInFolders: new Set() }), null);
    assert.equal(build({ vizType: 'bogus' as 'tree' }), null);
  });

  it('projects the whole tree for each of the four chart types', () => {
    for (const vizType of ['tree', 'radial', 'treemap', 'sunburst'] as const) {
      const data = build({ vizType });
      assert.ok(data, `${vizType} produces series data`);
      assert.deepEqual(paths(data), [ROOT, DOCS, REPORT, PHOTOS, JPG], vizType);
    }
  });

  it('highlights matches, dims the rest and expands the chain to a match', () => {
    const data = build({ searchHits: collectSearchHits(tree, 'pdf') });
    assert.ok(data);
    const match = find(data, REPORT);
    const sibling = find(data, PHOTOS);
    const docs = find(data, DOCS);
    assert.ok(match && sibling && docs);
    assert.equal(match.itemStyle?.borderColor, '#1976d2');
    assert.equal(match.itemStyle?.borderWidth, 2);
    assert.equal(match.label?.fontWeight, 'bold');
    assert.equal(match.label?.color, '#1976d2');
    assert.equal(sibling.itemStyle?.opacity, 0.2);
    assert.equal(sibling.label?.opacity, 0.2);
    assert.equal(docs.itemStyle?.opacity, undefined, 'an ancestor of a match is not dimmed');
    assert.equal(data?.collapsed, false, 'the root is expanded down to the match');
    assert.equal(docs.collapsed, false);
    assert.equal(sibling.collapsed, undefined, 'nothing forces the sibling open');
  });

  it('keeps the treemap colours while decorating a match', () => {
    const data = build({ vizType: 'treemap', searchHits: collectSearchHits(tree, 'docs') });
    const docs = find(data, DOCS);
    assert.ok(docs);
    assert.equal(typeof docs.itemStyle?.color, 'string', 'the size-weighted colour survives');
    assert.equal(docs.itemStyle?.borderColor, '#1976d2');
  });

  it('drops only the direct file children of a hidden folder', () => {
    const data = build({ hiddenFilesInFolders: new Set([DOCS]) });
    assert.deepEqual(paths(data), [ROOT, DOCS, PHOTOS, JPG]);
  });

  it('applies the hide-files filter per folder, not recursively', () => {
    const data = build({ hiddenFilesInFolders: new Set([ROOT]) });
    assert.deepEqual(paths(data), [ROOT, DOCS, REPORT, PHOTOS, JPG], 'the root has no direct file children; files deeper down stay');
  });

  it('filters a sub-folder in the set and keeps its own sub-directories', () => {
    const data = build({ hiddenFilesInFolders: new Set([PHOTOS]) });
    assert.deepEqual(paths(data), [ROOT, DOCS, REPORT, PHOTOS]);
  });
});
