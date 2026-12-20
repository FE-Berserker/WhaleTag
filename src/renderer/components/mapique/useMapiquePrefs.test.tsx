/**
 * Co-located tests for the per-location preference slice extracted from
 * `MapiqueView.tsx` into `mapique/useMapiquePrefs.ts` (docs/19 P3-30): the
 * stored values are applied when the location changes, unknown filter / sort
 * values are ignored, and a change is persisted under the location key once
 * the 200 ms debounce has passed. Storage is the real `localStorage` of jsdom.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useState } from 'react';

import type { TrayFilter, TraySort } from './constants';
import { useMapiquePrefs } from './useMapiquePrefs';

type TestingLibrary = typeof import('@testing-library/react');

const KEY = 'whale.mapique.loc-1';
const OTHER_KEY = 'whale.mapique.loc-2';

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;

function Harness({ locationId }: { locationId: string | null }) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [trayFilter, setTrayFilter] = useState<TrayFilter>('all');
  const [traySort, setTraySort] = useState<TraySort>('name');
  useMapiquePrefs({
    currentLocation: locationId === null ? null : { id: locationId },
    panelOpen,
    trayFilter,
    traySort,
    setPanelOpen,
    setTrayFilter,
    setTraySort,
  });
  return (
    <button type="button" onClick={() => setTrayFilter('located')}>
      {`${panelOpen}|${trayFilter}|${traySort}`}
    </button>
  );
}

function mount(locationId: string | null) {
  const view = render(<Harness locationId={locationId} />);
  return {
    view,
    text: () => view.getByRole('button').textContent,
  };
}

describe('useMapiquePrefs', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });
  after(() => cleanupDom?.());

  it('applies the stored preferences of the location on mount', () => {
    localStorage.setItem(KEY, JSON.stringify({ panelOpen: true, trayFilter: 'located', traySort: 'distance' }));
    const { text } = mount('loc-1');
    assert.equal(text(), 'true|located|distance');
  });

  it('ignores unknown filter and sort values and keeps what is not stored', () => {
    localStorage.setItem(KEY, JSON.stringify({ panelOpen: false, trayFilter: 'nope', traySort: 42 }));
    const { text } = mount('loc-1');
    assert.equal(text(), 'false|all|name');
  });

  it('starts from the defaults outside a location and writes nothing', async () => {
    const { text } = mount(null);
    assert.equal(text(), 'false|all|name');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    assert.equal(localStorage.length, 0);
  });

  it('re-reads the preferences when the location changes', () => {
    localStorage.setItem(KEY, JSON.stringify({ panelOpen: true, trayFilter: 'all', traySort: 'name' }));
    localStorage.setItem(OTHER_KEY, JSON.stringify({ panelOpen: false, trayFilter: 'unlocated', traySort: 'modified' }));
    const { view, text } = mount('loc-1');
    assert.equal(text(), 'true|all|name');
    view.rerender(<Harness locationId="loc-2" />);
    assert.equal(text(), 'false|unlocated|modified');
    view.rerender(<Harness locationId={null} />);
    assert.equal(text(), 'false|unlocated|modified');
  });

  it('persists a change under the location key once the debounce has passed', async () => {
    const { view, text } = mount('loc-1');
    fireEvent.click(view.getByRole('button'));
    assert.equal(text(), 'false|located|name');
    // Timers cannot have run in the same synchronous turn: the write is debounced.
    assert.equal(localStorage.getItem(KEY), null);
    await waitFor(() => assert.equal(localStorage.getItem(KEY), JSON.stringify({ panelOpen: false, trayFilter: 'located', traySort: 'name' })));
  });
});
