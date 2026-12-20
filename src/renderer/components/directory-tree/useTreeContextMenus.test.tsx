import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

type Rtl = typeof import('@testing-library/react');
type Hook = typeof import('./useTreeContextMenus').useTreeContextMenus;

let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let useTreeContextMenus: Hook;

/** Stands in for the tree root, a row inside it, an element elsewhere in the
 *  window (the file list) and the paper of an open menu. */
let root: HTMLDivElement;
let insideRoot: HTMLButtonElement;
let outside: HTMLButtonElement;
let menuPaper: HTMLDivElement;

const LEFT = 0;
const RIGHT = 2;

function fire(target: Element, type: 'mousedown' | 'contextmenu', button: number) {
  rtl.act(() => {
    target.dispatchEvent(
      new window.MouseEvent(type, { button, bubbles: true, cancelable: true })
    );
  });
}

const PHOTOS = { x: 10, y: 10, path: 'C:\\root\\photos', isDirectory: true };
const EMPTY = { x: 40, y: 300 };

function openBoth(result: { current: ReturnType<Hook> }) {
  rtl.act(() => {
    result.current.setCtxMenu(PHOTOS);
    result.current.setEmptyCtxMenu(EMPTY);
  });
}
before(async () => {
  cleanupDom = globalJsdom('<!doctype html><html><body></body></html>');
  rtl = await import('@testing-library/react');
  ({ useTreeContextMenus } = await import('./useTreeContextMenus'));
});

beforeEach(() => {
  document.body.innerHTML = '';
  menuPaper = document.createElement('div');
  menuPaper.setAttribute('role', 'menu');
  root = document.createElement('div');
  insideRoot = document.createElement('button');
  root.append(insideRoot);
  outside = document.createElement('button');
  document.body.append(menuPaper, root, outside);
});

afterEach(() => rtl.cleanup());
after(() => cleanupDom?.());

describe('useTreeContextMenus', () => {
  it('starts with both menus closed and no root to judge right-clicks by', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    assert.equal(result.current.ctxMenu, null);
    assert.equal(result.current.emptyCtxMenu, null);
    assert.equal(result.current.rootRef.current, null);
  });

  it('closes the empty-area menu on a left-click outside the menu paper, and only that menu', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    openBoth(result);
    fire(outside, 'mousedown', LEFT);
    assert.equal(result.current.emptyCtxMenu, null, 'the empty-area menu closed');
    assert.deepEqual(result.current.ctxMenu, PHOTOS, 'the per-entry menu is not its business');
  });

  it('leaves the empty-area menu open for a left-click on the menu paper, or for a right-click', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    openBoth(result);
    fire(menuPaper, 'mousedown', LEFT);
    fire(outside, 'mousedown', RIGHT);
    assert.deepEqual(result.current.emptyCtxMenu, EMPTY, 'still open');
  });

  it('closes both menus on a right-click outside the tree', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    result.current.rootRef.current = root;
    openBoth(result);
    fire(outside, 'contextmenu', RIGHT);
    assert.equal(result.current.ctxMenu, null);
    assert.equal(result.current.emptyCtxMenu, null);
  });

  it('leaves both menus to the tree when the right-click lands inside it', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    result.current.rootRef.current = root;
    openBoth(result);
    fire(insideRoot, 'contextmenu', RIGHT);
    assert.deepEqual(result.current.ctxMenu, PHOTOS);
    assert.deepEqual(result.current.emptyCtxMenu, EMPTY);
  });

  it('leaves both menus open for a right-click on the menu paper itself', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    result.current.rootRef.current = root;
    openBoth(result);
    fire(menuPaper, 'contextmenu', RIGHT);
    assert.deepEqual(result.current.ctxMenu, PHOTOS);
    assert.deepEqual(result.current.emptyCtxMenu, EMPTY);
  });

  it('counts every right-click outside the menu paper as outside while no root is set', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    openBoth(result);
    fire(insideRoot, 'contextmenu', RIGHT);
    assert.equal(result.current.ctxMenu, null);
    assert.equal(result.current.emptyCtxMenu, null);
  });

  it('closes the per-entry menu alone when it is the only one open', () => {
    const { result } = rtl.renderHook(() => useTreeContextMenus());
    result.current.rootRef.current = root;
    rtl.act(() => result.current.setCtxMenu(PHOTOS));
    fire(outside, 'contextmenu', RIGHT);
    assert.equal(result.current.ctxMenu, null);
  });
});
