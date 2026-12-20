/**
 * The list-view column strip (docs/05 §6a): select-all box, sort buttons,
 * resizable columns (preview while dragging, one commit on release, nothing
 * left behind on cancel) and the right-click column-visibility menu.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';

import type { SortState } from '../../hooks/DirectoryContentContextProvider';

type TestingLibrary = typeof import('@testing-library/react');
type ReactI18next = typeof import('react-i18next');
type LabelsModule = typeof import('./RowColumnLabels');

let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let I18nextProvider: ReactI18next['I18nextProvider'];
let RowColumnLabels: LabelsModule['RowColumnLabels'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  const { initReactI18next } = await import('react-i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          nSelected: '{{count}} selected',
          nSelectedHidden: '{{count}} hidden by the current filter',
          selectAll: 'Select all',
          sortBy: 'Sort by',
          columnResizeHandle: 'Resize {{column}} column',
        },
      },
    },
    interpolation: { escapeValue: false },
  });
  ({ cleanup, fireEvent, render, waitFor } = await import(
    '@testing-library/react'
  ));
  ({ I18nextProvider } = await import('react-i18next'));
  ({ RowColumnLabels } = await import('./RowColumnLabels'));
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

function renderHeader(
  width = 300,
  captureFails = false,
  hiddenColumns: readonly string[] = []
) {
  const commits: { column: string; width: number }[] = [];
  const view = render(
    <I18nextProvider i18n={i18next}>
      <RowColumnLabels
        selectAllState="unchecked"
        onToggleSelectAll={() => undefined}
        disabled={false}
        thumbSize={40}
        labels={{ name: 'Name', tags: 'Tags', size: 'Size', modified: 'Modified' }}
        sort={{ key: 'name', dir: 'asc' }}
        setSort={() => undefined}
        columnWidths={{ name: width, size: 80, modified: 150 }}
        hiddenColumns={hiddenColumns}
        setColumnWidth={(column, nextWidth) =>
          commits.push({ column, width: nextWidth })
        }
        toggleColumn={() => undefined}
      />
    </I18nextProvider>
  );
  const handle = view.getByTestId('column-resize-name');
  const nameHeader = view.getAllByRole('columnheader')[0];
  const capture = { set: 0, release: 0 };
  handle.setPointerCapture = () => {
    capture.set += 1;
    if (captureFails) throw new Error('pointer capture unavailable');
  };
  handle.releasePointerCapture = () => {
    capture.release += 1;
  };
  return { view, handle, nameHeader, commits, capture };
}

/** No drag implementation should install temporary document listeners. */
function watchDocumentDragListeners() {
  const original = document.addEventListener;
  const types = new Set([
    'mousemove',
    'mouseup',
    'pointermove',
    'pointerup',
    'pointercancel',
    'lostpointercapture',
  ]);
  let additions = 0;
  document.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    if (types.has(type)) additions += 1;
    return original.call(document, type, listener, options);
  } as typeof document.addEventListener;
  return {
    get additions() {
      return additions;
    },
    restore() {
      document.addEventListener = original;
    },
  };
}

function watchWindowFallbackListeners() {
  const originalAdd = window.addEventListener;
  const originalRemove = window.removeEventListener;
  const types = new Set(['pointerup', 'pointercancel']);
  let active = 0;
  window.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    if (types.has(type)) active += 1;
    return originalAdd.call(window, type, listener, options);
  } as typeof window.addEventListener;
  window.removeEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) {
    if (types.has(type)) active -= 1;
    return originalRemove.call(window, type, listener, options);
  } as typeof window.removeEventListener;
  return {
    get active() {
      return active;
    },
    restore() {
      window.addEventListener = originalAdd;
      window.removeEventListener = originalRemove;
    },
  };
}

describe('RowColumnLabels pointer resizing', () => {
  it('previews moves locally and commits exactly the final width on pointerup', () => {
    const listeners = watchDocumentDragListeners();
    try {
      const { handle, nameHeader, commits, capture } = renderHeader();
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 130 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '330px');
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 150 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '350px');
      assert.deepEqual(commits, [], 'pointermoves must not persist');

      // No trailing move at the release coordinate: pointerup supplies the
      // final value itself.
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 165 });
      assert.deepEqual(commits, [{ column: 'name', width: 365 }]);
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '300px');
      assert.equal(document.body.style.cursor, '');
      assert.equal(capture.set, 1);
      assert.equal(capture.release, 1);
      assert.equal(listeners.additions, 0);
    } finally {
      listeners.restore();
    }
  });

  it('clamps both the visual preview and the final commit to column bounds', () => {
    const { handle, nameHeader, commits } = renderHeader();
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: -500 });
    assert.equal(window.getComputedStyle(nameHeader).flexBasis, '120px');
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 1000 });
    assert.equal(window.getComputedStyle(nameHeader).flexBasis, '600px');
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 1000 });
    assert.deepEqual(commits, [{ column: 'name', width: 600 }]);
  });

  it('handles window up/cancel and unmount when pointer capture fails', () => {
    const { view, handle, nameHeader, commits } = renderHeader(300, true);
    const listeners = watchWindowFallbackListeners();
    try {
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
      assert.equal(listeners.active, 2);
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 150 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '350px');
      assert.deepEqual(commits, []);

      fireEvent.pointerUp(window, { pointerId: 1, clientX: 165 });
      assert.deepEqual(commits, [{ column: 'name', width: 365 }]);
      assert.equal(listeners.active, 0);
      assert.equal(document.body.style.cursor, '');
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 165 });
      assert.equal(commits.length, 1, 'a removed fallback cannot commit twice');

      fireEvent.pointerDown(handle, { pointerId: 2, clientX: 100 });
      assert.equal(listeners.active, 2);
      fireEvent.pointerCancel(window, { pointerId: 2, clientX: 150 });
      assert.equal(listeners.active, 0);
      assert.equal(commits.length, 1, 'window cancellation must not commit');

      fireEvent.pointerDown(handle, { pointerId: 3, clientX: 100 });
      assert.equal(listeners.active, 2);
      view.unmount();
      assert.equal(listeners.active, 0);
      fireEvent.pointerUp(window, { pointerId: 3, clientX: 150 });
      assert.equal(commits.length, 1, 'unmount must remove the fallback');
    } finally {
      listeners.restore();
    }
  });

  it('restores the controlled width on pointercancel and lost capture', () => {
    const listeners = watchDocumentDragListeners();
    try {
      const { handle, nameHeader, commits } = renderHeader();
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 150 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '350px');
      fireEvent.pointerCancel(handle, { pointerId: 1, clientX: 150 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '300px');
      assert.deepEqual(commits, []);
      assert.equal(document.body.style.cursor, '');

      fireEvent.pointerDown(handle, { pointerId: 2, clientX: 200 });
      fireEvent.pointerMove(handle, { pointerId: 2, clientX: 230 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '330px');
      fireEvent.lostPointerCapture(handle, { pointerId: 2, clientX: 230 });
      assert.equal(window.getComputedStyle(nameHeader).flexBasis, '300px');
      assert.deepEqual(commits, []);
      assert.equal(document.body.style.cursor, '');
      assert.equal(listeners.additions, 0);
    } finally {
      listeners.restore();
    }
  });

  it('cancels an active drag on unmount without leaking listeners', () => {
    const listeners = watchDocumentDragListeners();
    try {
      const { view, handle, commits, capture } = renderHeader();
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 150 });
      view.unmount();
      assert.deepEqual(commits, []);
      assert.equal(capture.release, 1);
      assert.equal(document.body.style.cursor, '');
      fireEvent.pointerUp(document, { pointerId: 1, clientX: 150 });
      assert.deepEqual(commits, []);
      assert.equal(listeners.additions, 0);
    } finally {
      listeners.restore();
    }
  });

  it('ignores the moves and releases of another pointer while a drag runs', () => {
    const { handle, nameHeader, commits, capture } = renderHeader();
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 160 });
    assert.equal(
      window.getComputedStyle(nameHeader).flexBasis,
      '300px',
      'another pointer cannot steer the drag'
    );
    fireEvent.pointerUp(handle, { pointerId: 2, clientX: 160 });
    assert.deepEqual(commits, []);
    assert.equal(capture.release, 0, 'the running drag keeps its capture');
    assert.equal(document.body.style.cursor, 'col-resize');

    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 130 });
    assert.equal(window.getComputedStyle(nameHeader).flexBasis, '330px');
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 130 });
    assert.deepEqual(commits, [{ column: 'name', width: 330 }]);
    assert.equal(capture.release, 1);
  });

  it('persists neither a click on a handle nor a drag back to its origin', () => {
    const { handle, nameHeader, commits, capture } = renderHeader();
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 100 });
    fireEvent.pointerDown(handle, { pointerId: 2, clientX: 100 });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 180 });
    assert.equal(window.getComputedStyle(nameHeader).flexBasis, '380px');
    fireEvent.pointerUp(handle, { pointerId: 2, clientX: 100 });
    assert.deepEqual(commits, []);
    assert.equal(window.getComputedStyle(nameHeader).flexBasis, '300px');
    assert.equal(capture.release, 2);
  });
});

describe('RowColumnLabels resize dividers', () => {
  const style = (element: Element) => window.getComputedStyle(element);

  it('keeps a faint divider between a column and its neighbour', () => {
    const { view } = renderHeader();
    const name = view.getByTestId('column-divider-name');
    const size = view.getByTestId('column-divider-size');
    const modified = view.getByTestId('column-divider-modified');
    assert.equal(style(name).opacity, '1');
    assert.equal(style(size).opacity, '1');
    // The last column's edge is the strip's own edge: no line until the
    // pointer is on that column.
    assert.equal(style(modified).opacity, '0');
    assert.equal(style(name).backgroundColor, style(size).backgroundColor);
  });

  it('lights the divider of the column under the pointer, then returns to the hairline', () => {
    const { view, nameHeader } = renderHeader();
    const divider = view.getByTestId('column-divider-name');
    const neighbour = view.getByTestId('column-divider-size');
    const hairline = style(divider).backgroundColor;
    assert.equal(style(neighbour).backgroundColor, hairline);

    fireEvent.mouseEnter(nameHeader);
    assert.notEqual(style(divider).backgroundColor, hairline);
    assert.equal(
      style(neighbour).backgroundColor,
      hairline,
      'other columns keep the hairline'
    );

    fireEvent.mouseLeave(nameHeader);
    assert.equal(style(divider).backgroundColor, hairline);
  });

  it('keeps the divider lit for the whole drag, wherever the pointer goes', () => {
    const { view, handle, nameHeader } = renderHeader();
    const divider = () => style(view.getByTestId('column-divider-name'));
    const hairline = divider().backgroundColor;
    assert.ok(hairline, 'the divider is styled at all');

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 130 });
    // A captured pointer can leave the column while the drag still runs.
    fireEvent.mouseLeave(nameHeader);
    assert.notEqual(divider().backgroundColor, hairline);

    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 130 });
    assert.equal(divider().backgroundColor, hairline);
  });

  it('moves the edge rule to the new last column when the last one is hidden', () => {
    const { view } = renderHeader(300, false, ['modified']);
    assert.equal(view.queryByTestId('column-divider-modified'), null);
    assert.equal(style(view.getByTestId('column-divider-size')).opacity, '0');
    assert.equal(style(view.getByTestId('column-divider-name')).opacity, '1');
  });

  it('lets the pointer through the hairline to the resize handle behind it', () => {
    const { view } = renderHeader();
    assert.equal(style(view.getByTestId('column-divider-name')).pointerEvents, 'none');
  });
});

describe('RowColumnLabels sorting and the column menu', () => {
  function renderStrip(sort: SortState) {
    const sortCalls: SortState[] = [];
    const toggled: string[] = [];
    const view = render(
      <I18nextProvider i18n={i18next}>
        <RowColumnLabels
          selectAllState="unchecked"
          onToggleSelectAll={() => undefined}
          disabled={false}
          thumbSize={40}
          labels={{ name: 'Name', tags: 'Tags', size: 'Size', modified: 'Modified' }}
          sort={sort}
          setSort={(next) => sortCalls.push(next)}
          columnWidths={{ name: 300, size: 80, modified: 150 }}
          hiddenColumns={[]}
          setColumnWidth={() => undefined}
          toggleColumn={(column) => toggled.push(column)}
        />
      </I18nextProvider>
    );
    return { view, sortCalls, toggled };
  }

  it('starts ascending on another column and flips the direction of the active one', () => {
    const active = renderStrip({ key: 'name', dir: 'asc' });
    fireEvent.click(active.view.getByRole('button', { name: 'Sort by Size' }));
    assert.deepEqual(active.sortCalls, [{ key: 'size', dir: 'asc' }]);
    active.view.unmount();

    const same = renderStrip({ key: 'size', dir: 'asc' });
    fireEvent.click(same.view.getByRole('button', { name: 'Sort by Size' }));
    assert.deepEqual(same.sortCalls, [{ key: 'size', dir: 'desc' }]);
    same.view.unmount();

    const descending = renderStrip({ key: 'size', dir: 'desc' });
    fireEvent.click(
      descending.view.getByRole('button', { name: 'Sort by Size' })
    );
    assert.deepEqual(descending.sortCalls, [{ key: 'size', dir: 'asc' }]);
  });

  it('opens the column-visibility menu on right-click and keeps the tags column', async () => {
    const { view, toggled } = renderStrip({ key: 'name', dir: 'asc' });
    const strip = view.container.firstElementChild as HTMLElement;
    fireEvent.contextMenu(strip, { clientX: 120, clientY: 24 });

    const tags = await view.findByRole('menuitem', { name: 'Tags' });
    assert.equal(tags.getAttribute('aria-disabled'), 'true');
    fireEvent.click(tags);
    assert.deepEqual(toggled, []);

    fireEvent.click(view.getByRole('menuitem', { name: 'Size' }));
    assert.deepEqual(toggled, ['size']);
    await waitFor(() => assert.equal(view.queryByRole('menuitem'), null));
  });

  it('marks the active sort column and the resize handles for assistive tech', () => {
    const { view } = renderStrip({ key: 'modified', dir: 'desc' });
    // columnheaders in strip order: name, tags, size, modified.
    const [name, , size, modified] = view.getAllByRole('columnheader');
    assert.equal(modified.getAttribute('aria-sort'), 'descending');
    assert.equal(name.getAttribute('aria-sort'), null);
    assert.equal(size.getAttribute('aria-sort'), null);
    assert.equal(
      view.getByRole('button', { name: 'Sort by Modified' }).textContent,
      'Modified'
    );
    assert.equal(
      view
        .getByTestId('column-resize-size')
        .getAttribute('aria-label'),
      'Resize size column'
    );
    assert.equal(
      view.getByRole('checkbox', { name: 'Select all' }).getAttribute('type'),
      'checkbox'
    );
  });
});
