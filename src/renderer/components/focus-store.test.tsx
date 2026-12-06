import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';

/**
 * H.23 P1-1 keyboard cursor as a store. The point of the store is narrow and
 * worth pinning: moving the cursor must render the owner and the two cells
 * whose outline flips — and nothing else.
 */

let cleanupDom: (() => void) | undefined;
let rtl: typeof import('@testing-library/react');
let React: typeof import('react');
let storeModule: typeof import('./focus-store');

type OwnerApi = ReturnType<typeof storeModule.useFocusIndexStore> | null;

before(async () => {
  cleanupDom = globalJsdom();
  rtl = await import('@testing-library/react');
  React = await import('react');
  storeModule = await import('./focus-store');
});

after(() => {
  cleanupDom?.();
});

describe('focus-store', () => {
  it('NO_FOCUS is never focused and accepts a subscriber without events', () => {
    const { NO_FOCUS } = storeModule;
    assert.equal(NO_FOCUS.get(), null);
    let calls = 0;
    const unsubscribe = NO_FOCUS.subscribe(() => {
      calls += 1;
    });
    assert.equal(typeof unsubscribe, 'function');
    unsubscribe();
    assert.equal(calls, 0);
  });

  it('keeps the store and the setter stable and skips no-op writes', () => {
    const { useFocusIndexStore } = storeModule;
    let latest: OwnerApi = null;
    const seen: Array<{ store: unknown; setter: unknown }> = [];

    function Owner() {
      const api = useFocusIndexStore(5);
      latest = api;
      seen.push({ store: api.store, setter: api.setFocusIndex });
      return React.createElement('span', null, String(api.focusIndex));
    }

    const view = rtl.render(React.createElement(Owner));
    try {
      assert.equal(view.container.textContent, '5', 'the initial index is reported');
      assert.equal(latest!.focusIndex, 5);

      let notifications = 0;
      const unsubscribe = latest!.store.subscribe(() => {
        notifications += 1;
      });

      rtl.act(() => {
        latest!.setFocusIndex(5); // same value
      });
      assert.equal(notifications, 0, 'writing the current index notifies nobody');
      assert.equal(seen.length, 1, 'and does not render the owner');

      rtl.act(() => {
        latest!.setFocusIndex(7);
      });
      assert.equal(notifications, 1);
      assert.equal(seen.length, 2, 'a real change renders the owner once');
      assert.equal(latest!.focusIndex, 7);
      assert.equal(latest!.store.get(), 7);
      assert.equal(view.container.textContent, '7');

      assert.equal(seen[1].store, seen[0].store, 'store identity survives a render');
      assert.equal(seen[1].setter, seen[0].setter, 'setter identity survives a render');

      unsubscribe();
      rtl.act(() => {
        latest!.setFocusIndex(9);
      });
      assert.equal(notifications, 1, 'an unsubscribed listener hears nothing');
    } finally {
      view.unmount();
    }
  });

  it('renders only the cells whose outline flips when the cursor moves', () => {
    const { useFocusIndexStore } = storeModule;
    const renders = [0, 0, 0];
    let owner: OwnerApi = null;

    // Memoized like react-window's own rows: the parent re-renders when the
    // cursor moves, and a cell whose props did not change must be skipped.
    const Cell = React.memo(function Cell({ index }: { index: number }) {
      const focused = storeModule.useIsFocused(owner!.store, index);
      renders[index] += 1;
      return React.createElement('i', { 'data-focused': focused }, null);
    });

    function Owner() {
      owner = useFocusIndexStore(null);
      return React.createElement(
        'div',
        null,
        [0, 1, 2].map((index) => React.createElement(Cell, { key: index, index }))
      );
    }

    const view = rtl.render(React.createElement(Owner));
    try {
      assert.deepEqual(renders, [1, 1, 1], 'one render per cell on mount');
      assert.equal(
        view.container.querySelectorAll('[data-focused="true"]').length,
        0,
        'nothing is focused yet'
      );

      rtl.act(() => {
        owner!.setFocusIndex(1);
      });
      assert.deepEqual(renders, [1, 2, 1], 'only the cell that gained the outline');
      assert.equal(
        view.container.querySelectorAll('[data-focused="true"]').length,
        1,
        'exactly one outline'
      );

      rtl.act(() => {
        owner!.setFocusIndex(2);
      });
      assert.deepEqual(
        renders,
        [1, 3, 2],
        'the cell that lost it and the cell that gained it — not the rest'
      );

      const focused = view.container.querySelector('[data-focused="true"]');
      assert.equal(focused?.parentElement?.children[2], focused, 'the outline is on cell 2');
    } finally {
      view.unmount();
    }
  });

  it('notifies a subscriber added during a notification only on the next change', () => {
    const { useFocusIndexStore } = storeModule;
    let owner: OwnerApi = null;
    function Owner() {
      owner = useFocusIndexStore(0);
      return null;
    }
    const view = rtl.render(React.createElement(Owner));
    try {
      const order: string[] = [];
      owner!.store.subscribe(() => {
        order.push('first');
        owner!.store.subscribe(() => {
          order.push('late');
        });
      });
      owner!.store.subscribe(() => {
        order.push('second');
      });
      owner!.store.get();
      rtl.act(() => {
        owner!.setFocusIndex(1);
      });
      assert.deepEqual(order, ['first', 'second'], 'a late subscriber is not called mid-loop');
      rtl.act(() => {
        owner!.setFocusIndex(2);
      });
      // Insertion order: the late subscriber queued after "second".
      assert.deepEqual(order, ['first', 'second', 'first', 'second', 'late']);
    } finally {
      view.unmount();
    }
  });
});
