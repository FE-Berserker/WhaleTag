/**
 * The per-node right-click menu on its own: which items a directory node and
 * a file node offer, the expand / collapse wording that follows the folder's
 * current state, read-only disabling, and that an item runs its action.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import type { FolderVizNodeMenuProps } from './FolderVizNodeMenu';
import type { FolderVizNodeContext } from './useFolderVizNodeActions';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let screen: TestingLibrary['screen'];
let waitFor: TestingLibrary['waitFor'];
let FolderVizNodeMenu: typeof import('./FolderVizNodeMenu').default;
let cleanupDom: (() => void) | undefined;

const t = ((key: string) => key) as unknown as TFunction;

const DOCS = '/root/Docs';
const NOTE = '/root/Docs/note.txt';
const DIR: FolderVizNodeContext = { x: 10, y: 20, path: DOCS, isDirectory: true, name: 'Docs' };
const FILE: FolderVizNodeContext = { x: 10, y: 20, path: NOTE, isDirectory: false, name: 'note.txt' };

function mount(overrides: Partial<FolderVizNodeMenuProps> = {}) {
  cleanup();
  const calls: Record<string, number> = {};
  const cb = (name: string) => (): void => {
    calls[name] = (calls[name] ?? 0) + 1;
  };
  const props: FolderVizNodeMenuProps = {
    t,
    nodeCtx: null,
    onClose: cb('close'),
    hiddenFilesInFolders: new Set<string>(),
    readOnly: false,
    onEnterDir: cb('enterDir'),
    onToggleFolderFiles: cb('toggle'),
    onOpenFile: cb('openFile'),
    onOpenWithDefaultApp: cb('openNative'),
    onReveal: cb('reveal'),
    onSetThumb: cb('setThumb'),
    ...overrides,
  };
  const view = render(<FolderVizNodeMenu {...props} />);
  const item = (name: string): HTMLElement => screen.getByRole('menuitem', { name });
  /** A disabled MenuItem stays focusable: it carries `aria-disabled`, not `disabled`. */
  const isDisabled = (el: HTMLElement): boolean => el.getAttribute('aria-disabled') === 'true';
  /** Item labels in menu order; an open menu mounts its items in a portal. */
  const itemNames = async (): Promise<string[]> =>
    (await screen.findAllByRole('menuitem')).map((el) => el.textContent ?? '');
  /** Let the exit transition finish so no Popover outlives the test. */
  const close = async (): Promise<void> => {
    view.rerender(<FolderVizNodeMenu {...props} nodeCtx={null} />);
    await waitFor(() => assert.ok(screen.queryByRole('menu') === null, 'the menu left the DOM'));
  };
  return { view, calls, item, isDisabled, itemNames, close };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react'));
  ({ default: FolderVizNodeMenu } = await import('./FolderVizNodeMenu'));
});

afterEach(() => {
  cleanup();
});

after(() => cleanupDom?.());

describe('FolderVizNodeMenu', () => {
  it('stays closed without a node', () => {
    const { view } = mount();
    assert.ok(view.queryByRole('menu') === null);
    assert.ok(screen.queryByRole('menuitem') === null);
  });

  it('offers a directory: enter, collapse its files, reveal, set thumbnail', async () => {
    const { itemNames, close } = mount({ nodeCtx: DIR });
    assert.deepEqual(await itemNames(), [
      'folderVizEnterDir',
      'folderVizCollapseFolder',
      'revealInExplorer',
      'setFolderThumbnail',
    ]);
    await close();
  });

  it('offers 展开 for a folder whose files are already hidden', async () => {
    const { itemNames, close } = mount({
      nodeCtx: DIR,
      hiddenFilesInFolders: new Set([DOCS]),
    });
    assert.deepEqual(await itemNames(), [
      'folderVizEnterDir',
      'folderVizExpandFolder',
      'revealInExplorer',
      'setFolderThumbnail',
    ]);
    await close();
  });

  it('offers a file: open, open with the default app, reveal', async () => {
    const { itemNames, close } = mount({ nodeCtx: FILE });
    assert.deepEqual(await itemNames(), ['open', 'openWithDefaultApp', 'revealInExplorer']);
    await close();
  });

  it('disables the writing actions of a directory on a read-only location', async () => {
    const { item, isDisabled, calls, close } = mount({ nodeCtx: DIR, readOnly: true });
    assert.equal(isDisabled(item('folderVizEnterDir')), true);
    assert.equal(isDisabled(item('setFolderThumbnail')), true);
    assert.equal(isDisabled(item('folderVizCollapseFolder')), false);
    assert.equal(isDisabled(item('revealInExplorer')), false);
    fireEvent.click(item('folderVizEnterDir'));
    assert.equal(calls.enterDir ?? 0, 0, 'a disabled item swallows the click');
    await close();
  });

  it('keeps opening a file available on a read-only location', async () => {
    const { item, isDisabled, close } = mount({ nodeCtx: FILE, readOnly: true });
    assert.equal(isDisabled(item('open')), false);
    assert.equal(isDisabled(item('openWithDefaultApp')), false);
    assert.equal(isDisabled(item('revealInExplorer')), false);
    await close();
  });

  it('disables nothing on a writable location', async () => {
    const { item, isDisabled, close } = mount({ nodeCtx: DIR });
    for (const name of ['folderVizEnterDir', 'folderVizCollapseFolder', 'revealInExplorer', 'setFolderThumbnail']) {
      assert.equal(isDisabled(item(name)), false, name);
    }
    await close();
  });

  it('runs the action behind an item', async () => {
    const { item, calls, close } = mount({ nodeCtx: DIR });
    fireEvent.click(item('folderVizEnterDir'));
    fireEvent.click(item('folderVizCollapseFolder'));
    fireEvent.click(item('revealInExplorer'));
    fireEvent.click(item('setFolderThumbnail'));
    assert.deepEqual(calls, { enterDir: 1, toggle: 1, reveal: 1, setThumb: 1 });
    await close();
  });

  it('runs the file actions', async () => {
    const { item, calls, close } = mount({ nodeCtx: FILE });
    fireEvent.click(item('open'));
    fireEvent.click(item('openWithDefaultApp'));
    fireEvent.click(item('revealInExplorer'));
    assert.deepEqual(calls, { openFile: 1, openNative: 1, reveal: 1 });
    await close();
  });

  it('reports an Escape key press to the owner', async () => {
    const { calls, close } = mount({ nodeCtx: DIR });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => assert.equal(calls.close, 1));
    await close();
  });
});
