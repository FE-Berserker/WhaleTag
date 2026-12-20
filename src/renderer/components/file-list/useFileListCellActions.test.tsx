/**
 * Co-located tests for the per-cell UI sinks extracted from `FileList.tsx`
 * into `file-list/useFileListCellActions.ts` (P2 FileList split). The hook
 * only forwards to FileList-owned state setters; what matters is where each
 * gesture lands and that every handler keeps its identity while its inputs
 * do not change (react-window's per-row memo relies on that).
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import type { Dispatch, SetStateAction } from 'react';

import {
  useFileListCellActions,
  type CreateWithTagState,
  type EntryContextMenuState,
  type FileListCellActions,
  type TagContextMenuState,
} from './useFileListCellActions';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const A: DirEntry = {
  name: 'a.txt',
  path: '/root/a.txt',
  isFile: true,
  isDirectory: false,
  size: 0,
  modified: '1970-01-01T00:00:00.000Z',
  extension: 'txt',
};

const sinks = {
  activeTag: [] as Array<string | null>,
  tagCtx: [] as unknown[],
  ctxMenu: [] as unknown[],
  createWithTag: [] as unknown[],
};

interface ProbeProps {
  activeTag?: string | null;
  seen: { current: FileListCellActions | null };
}

// Module-level constants: the hook documents the three setters as `useState`
// setters (reference-stable), and its callbacks list them as dependencies.
// The hook types the three context setters as `useState` setters (they take
// an update function too); these tests only ever pass values.
const setActiveTag: Dispatch<SetStateAction<string | null>> = (tag) => {
  sinks.activeTag.push(tag as string | null);
};
const setTagCtx: Dispatch<SetStateAction<TagContextMenuState | null>> = (
  ctx
) => {
  sinks.tagCtx.push(ctx as TagContextMenuState | null);
};
const setCtxMenu: Dispatch<SetStateAction<EntryContextMenuState | null>> = (
  ctx
) => {
  sinks.ctxMenu.push(ctx as EntryContextMenuState | null);
};
const setCreateWithTag: Dispatch<SetStateAction<CreateWithTagState | null>> = (
  state
) => {
  sinks.createWithTag.push(state as CreateWithTagState | null);
};

function Probe({ activeTag = null, seen }: ProbeProps) {
  seen.current = useFileListCellActions({
    activeTag,
    setActiveTag,
    setTagCtx,
    setCtxMenu,
    setCreateWithTag,
  });
  return null;
}

function mount(activeTag: string | null = null) {
  const seen = { current: null as FileListCellActions | null };
  const view = render(<Probe activeTag={activeTag} seen={seen} />);
  const current = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  const rerender = (tag: string | null) =>
    view.rerender(<Probe activeTag={tag} seen={seen} />);
  return { current, rerender };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
  for (const list of Object.values(sinks)) list.length = 0;
});
after(() => cleanupDom?.());

describe('useFileListCellActions', () => {
  it('toggles the active tag from a clicked tag chip', () => {
    const { current } = mount();
    current().onClickTag('red');
    assert.deepEqual(sinks.activeTag, ['red']);
    mount('red').current().onClickTag('red');
    assert.deepEqual(sinks.activeTag, ['red', null]);
  });

  it('opens the tag-chip menu of a row', () => {
    const { current } = mount();
    current().onTagContextMenu(A, 'red', 10, 20);
    assert.deepEqual(sinks.tagCtx, [{ entry: A, tag: 'red', x: 10, y: 20 }]);
  });

  it('opens the entry menu of a row', () => {
    const { current } = mount();
    current().onContextEntry(A, 1, 2);
    assert.deepEqual(sinks.ctxMenu, [{ x: 1, y: 2, entry: A }]);
  });

  it('pre-selects a tag for a new file or folder', () => {
    const { current } = mount();
    current().onCreateTagged('file', 'red');
    current().onCreateTagged('folder', 'blue');
    assert.deepEqual(sinks.createWithTag, [
      { kind: 'file', tag: 'red' },
      { kind: 'folder', tag: 'blue' },
    ]);
  });

  it('routes the "more actions" button to the entry menu', () => {
    const { current } = mount();
    current().onMoreFileActions(A, 3, 4);
    assert.deepEqual(sinks.ctxMenu, [{ x: 3, y: 4, entry: A }]);
  });

  it('keeps every handler identical until the active tag changes', () => {
    const { current, rerender } = mount();
    const first = current();
    rerender(null);
    const again = current();
    assert.equal(again.onClickTag, first.onClickTag);
    assert.equal(again.onTagContextMenu, first.onTagContextMenu);
    assert.equal(again.onContextEntry, first.onContextEntry);
    assert.equal(again.onCreateTagged, first.onCreateTagged);
    assert.equal(again.onMoreFileActions, first.onMoreFileActions);

    rerender('red');
    const afterTag = current();
    assert.notEqual(afterTag.onClickTag, first.onClickTag);
    assert.equal(afterTag.onContextEntry, first.onContextEntry);
    assert.equal(afterTag.onMoreFileActions, first.onMoreFileActions);
  });
});
