/**
 * `useFolderVizPrefs`: the default chart type, hydration per location, and
 * the debounced (200 ms) save that a later change or an unmount cancels.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { FolderVizType } from '../../domain/folderviz';
import { useFolderVizPrefs } from './useFolderVizPrefs';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

interface Seen {
  vizType: FolderVizType;
  setVizType: (next: FolderVizType) => void;
}

function Probe({
  locationId,
  seen,
}: {
  locationId: string | undefined;
  seen: { current: Seen | null };
}) {
  const [vizType, setVizType] = useFolderVizPrefs(locationId);
  seen.current = { vizType, setVizType };
  return null;
}

function mount(locationId: string | undefined) {
  const seen = { current: null as Seen | null };
  const view = render(<Probe locationId={locationId} seen={seen} />);
  const current = (): Seen => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  const moveTo = (next: string) => {
    view.rerender(<Probe locationId={next} seen={seen} />);
  };
  return { view, current, moveTo };
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

after(() => cleanupDom?.());

describe('useFolderVizPrefs', () => {
  it('defaults to tree and never touches storage without a location', async () => {
    const { current } = mount(undefined);
    assert.equal(current().vizType, 'tree');
    await act(async () => {
      await wait(260);
    });
    assert.equal(localStorage.length, 0, 'no location → nothing to persist');
  });

  it('hydrates the chart type saved for the location and follows location changes', () => {
    localStorage.setItem('whale.folderViz.loc-1', JSON.stringify({ vizType: 'sunburst' }));
    localStorage.setItem('whale.folderViz.loc-2', JSON.stringify({ vizType: 'treemap' }));
    const { current, moveTo } = mount('loc-1');
    assert.equal(current().vizType, 'sunburst');
    moveTo('loc-2');
    assert.equal(current().vizType, 'treemap');
  });

  it('keeps the current chart type for a location without saved prefs', () => {
    localStorage.setItem('whale.folderViz.loc-1', JSON.stringify({ vizType: 'sunburst' }));
    const { current, moveTo } = mount('loc-1');
    moveTo('loc-3');
    assert.equal(current().vizType, 'sunburst', 'no saved prefs → not reset to the default');
  });

  it('persists a change once the 200 ms debounce settles', async () => {
    const { current } = mount('loc-1');
    act(() => current().setVizType('radial'));
    assert.equal(current().vizType, 'radial', 'the value updates immediately');
    await act(async () => {
      await wait(80);
    });
    assert.equal(
      localStorage.getItem('whale.folderViz.loc-1'),
      null,
      'the change reset the pending save'
    );
    await act(async () => {
      await wait(200);
    });
    assert.equal(localStorage.getItem('whale.folderViz.loc-1'), '{"vizType":"radial"}');
  });

  it('cancels a pending save on unmount', async () => {
    const { view, current } = mount('loc-1');
    act(() => current().setVizType('radial'));
    view.unmount();
    await act(async () => {
      await wait(260);
    });
    assert.equal(localStorage.getItem('whale.folderViz.loc-1'), null);
  });
});
