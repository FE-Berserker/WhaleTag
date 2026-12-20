/**
 * Co-located tests for the context-menu state extracted from
 * `MapiqueView.tsx` into `mapique/useMapiqueContextMenu.ts` (docs/19 P3-30):
 * the three menu kinds, and how a tray row finds its coordinates.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MouseEvent as ReactMouseEvent } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  useMapiqueContextMenu,
  type MapiqueContextMenuParams,
} from './useMapiqueContextMenu';

type TestingLibrary = typeof import('@testing-library/react');
type Maps = Pick<MapiqueContextMenuParams, 'geoByName' | 'tagsByName'>;

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let cleanupDom: (() => void) | undefined;

const NO_MAPS: Maps = { geoByName: new Map(), tagsByName: new Map() };

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: name.slice(name.lastIndexOf('.') + 1),
  };
}

function mount(maps: Maps = NO_MAPS) {
  const view = renderHook((props: Maps) => useMapiqueContextMenu(props), {
    initialProps: maps,
  });
  return { current: () => view.result.current };
}

describe('useMapiqueContextMenu', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  });
  afterEach(() => cleanup());
  after(() => cleanupDom?.());

  it('starts closed and opens the blank-map menu at the clicked point', () => {
    const { current } = mount();
    assert.equal(current().ctxMenu, null);
    act(() => current().handleMapContextMenu(31.2304, 121.4737, 10, 20));
    assert.deepEqual(current().ctxMenu, { x: 10, y: 20, type: 'blank', lat: 31.2304, lng: 121.4737 });
  });

  it('turns a right-click on the view root into a blank menu without coordinates', () => {
    const { current } = mount();
    const events: string[] = [];
    const event = {
      clientX: 4,
      clientY: 5,
      preventDefault: () => {
        events.push('preventDefault');
      },
      stopPropagation: () => {
        events.push('stopPropagation');
      },
    } as unknown as ReactMouseEvent;
    act(() => current().handleContextMenu(event));
    assert.deepEqual(events, ['preventDefault', 'stopPropagation']);
    assert.deepEqual(current().ctxMenu, { x: 4, y: 5, type: 'blank' });
  });

  it('resolves a tray row through geoByName, then through its geo tag', () => {
    const a = entry('a.jpg');
    const b = entry('b.jpg');
    const c = entry('c.jpg');
    const d = entry('d.jpg');
    const { current } = mount({
      geoByName: new Map([
        [a.path, { lat: 1, lng: 2 }],
        [d.path, null],
      ]),
      tagsByName: new Map([
        [b.path, ['geo:3.5,4.5', 'holiday']],
        [c.path, ['geo:not-a-number,1']],
        [d.path, ['geo:5,6']],
      ]),
    });
    act(() => current().handleTrayContextMenu(a, 0, 1));
    assert.deepEqual(current().ctxMenu, { x: 0, y: 1, type: 'tray', entry: a, lat: 1, lng: 2 });
    act(() => current().handleTrayContextMenu(b, 2, 3));
    assert.deepEqual(current().ctxMenu, { x: 2, y: 3, type: 'tray', entry: b, lat: 3.5, lng: 4.5 });
    act(() => current().handleTrayContextMenu(d, 4, 5));
    assert.deepEqual(current().ctxMenu, { x: 4, y: 5, type: 'tray', entry: d, lat: 5, lng: 6 });
    act(() => current().handleTrayContextMenu(c, 6, 7));
    assert.deepEqual(current().ctxMenu, {
      x: 6,
      y: 7,
      type: 'tray',
      entry: c,
      lat: undefined,
      lng: undefined,
    });
  });

  it('opens the marker menu with the entry and coordinates of the marker', () => {
    const geo = { entry: entry('a.jpg'), lat: 9, lng: 8, source: 'tag' } as const;
    const { current } = mount();
    act(() => current().handleMarkerContextMenu(geo, 11, 12));
    assert.deepEqual(current().ctxMenu, {
      x: 11,
      y: 12,
      type: 'marker',
      entry: geo.entry,
      lat: 9,
      lng: 8,
    });
  });

  it('closes through setCtxMenu', () => {
    const { current } = mount();
    act(() => current().handleMapContextMenu(1, 2, 3, 4));
    assert.notEqual(current().ctxMenu, null);
    act(() => current().setCtxMenu(null));
    assert.equal(current().ctxMenu, null);
  });
});
