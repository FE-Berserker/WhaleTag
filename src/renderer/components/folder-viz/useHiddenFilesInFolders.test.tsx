/**
 * `useHiddenFilesInFolders`: the per-folder toggle and the two global
 * toolbar actions (expand all = clear, collapse all = every directory).
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { FolderVizNode } from '../../domain/folderviz';
import { useHiddenFilesInFolders } from './useHiddenFilesInFolders';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

interface Seen {
  hiddenFilesInFolders: Set<string>;
  toggleFolderFiles: (path: string) => void;
  expandAllFiles: () => void;
  collapseAllFiles: () => void;
}

function Probe({ tree, seen }: { tree: FolderVizNode | null; seen: { current: Seen | null } }) {
  seen.current = useHiddenFilesInFolders(tree);
  return null;
}

const ROOT = '/root';
const DOCS = '/root/Docs';
const JPG = '/root/Docs/a.jpg';

const tree: FolderVizNode = {
  name: 'root',
  path: ROOT,
  isDirectory: true,
  size: 100,
  value: 100,
  fileCount: 1,
  children: [
    {
      name: 'Docs',
      path: DOCS,
      isDirectory: true,
      size: 100,
      value: 100,
      fileCount: 1,
      children: [
        { name: 'a.jpg', path: JPG, isDirectory: false, size: 100, value: 100, fileCount: 0 },
      ],
    },
    { name: 'b.txt', path: '/root/b.txt', isDirectory: false, size: 0, value: 0, fileCount: 0 },
  ],
};

function mount(node: FolderVizNode | null = tree) {
  const seen = { current: null as Seen | null };
  const view = render(<Probe tree={node} seen={seen} />);
  const current = (): Seen => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { view, current };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});

afterEach(() => {
  cleanup();
});

after(() => cleanupDom?.());

describe('useHiddenFilesInFolders', () => {
  it('starts with an empty set', () => {
    const { current } = mount();
    assert.equal(current().hiddenFilesInFolders.size, 0);
  });

  it('toggles a folder: first hide its files, then show them again', () => {
    const { current } = mount();
    act(() => current().toggleFolderFiles(DOCS));
    assert.deepEqual([...current().hiddenFilesInFolders], [DOCS]);
    act(() => current().toggleFolderFiles(DOCS));
    assert.equal(current().hiddenFilesInFolders.size, 0);
  });

  it('tracks folders independently', () => {
    const { current } = mount();
    act(() => current().toggleFolderFiles(DOCS));
    act(() => current().toggleFolderFiles(ROOT));
    assert.deepEqual([...current().hiddenFilesInFolders].sort(), [DOCS, ROOT].sort());
    act(() => current().toggleFolderFiles(DOCS));
    assert.deepEqual([...current().hiddenFilesInFolders], [ROOT]);
  });

  it('expandAllFiles clears the whole set', () => {
    const { current } = mount();
    act(() => current().collapseAllFiles());
    act(() => current().expandAllFiles());
    assert.equal(current().hiddenFilesInFolders.size, 0);
  });

  it('collapseAllFiles adds every directory of the tree and no file', () => {
    const { current } = mount();
    act(() => current().collapseAllFiles());
    assert.deepEqual([...current().hiddenFilesInFolders].sort(), [DOCS, ROOT].sort());
    assert.equal(current().hiddenFilesInFolders.has(JPG), false);
    assert.equal(current().hiddenFilesInFolders.has('/root/b.txt'), false);
  });

  it('leaves the set alone when there is no tree', () => {
    const { current } = mount(null);
    act(() => current().toggleFolderFiles(DOCS));
    act(() => current().collapseAllFiles());
    assert.deepEqual([...current().hiddenFilesInFolders], [DOCS]);
  });
});
