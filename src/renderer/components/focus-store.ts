import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';

/**
 * H.23 P1-1 keyboard cursor, published as a store instead of a plain prop.
 *
 * `focusIndex` used to ride inside the per-cell data bag. Every ↑↓ press
 * changed the bag's identity, and react-window shallow-compares that bag for
 * each mounted row/tile — so one key press re-rendered every visible cell to
 * move a single outline. With a store the bag keeps a stable `focusStore`
 * field and each cell subscribes for itself: only the cell that loses the
 * outline and the one that gains it render. A cell reads its own state with
 * `useIsFocused(store, index)`.
 */
export interface FocusIndexStore {
  /** The focused index, or `null` when nothing is focused. */
  get: () => number | null;
  /** Call `listener` whenever the value may have changed. Returns unsubscribe.
   *  Declared as a function property (not a method) because it is handed to
   *  `useSyncExternalStore` on its own, without its receiver. */
  subscribe: (listener: () => void) => () => void;
}

/** A store that is never focused: for callers that have no cursor to follow. */
export const NO_FOCUS: FocusIndexStore = {
  get: () => null,
  subscribe: () => () => undefined,
};

/**
 * True while the cursor sits on `index`. This is what a cell subscribes to:
 * the snapshot is this cell's own boolean, so React's `useSyncExternalStore`
 * re-renders a cell only when its outline flips. (Subscribing to the index
 * itself would wake every cell on every move — the store value did change
 * for all of them — which is exactly the cost being removed.)
 */
export function useIsFocused(store: FocusIndexStore, index: number): boolean {
  const isSelected = useCallback(() => store.get() === index, [store, index]);
  return useSyncExternalStore(store.subscribe, isSelected, isSelected);
}

/** `setFocusIndex` accepts a value or an updater over the current one, like
 *  React's own state setter. */
export type FocusIndexSetter = (
  next: number | null | ((prev: number | null) => number | null)
) => void;

/**
 * Own the cursor. The owner component renders with `focusIndex` exactly as it
 * would with `useState`, and hands the stable `store` down to its cells.
 */
export function useFocusIndexStore(initial: number | null = null): {
  focusIndex: number | null;
  setFocusIndex: FocusIndexSetter;
  store: FocusIndexStore;
} {
  const valueRef = useRef<number | null>(initial);
  const listenersRef = useRef(new Set<() => void>());
  const store = useMemo<FocusIndexStore>(
    () => ({
      get: () => valueRef.current,
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
    }),
    []
  );
  const setFocusIndex = useCallback<FocusIndexSetter>((next) => {
    const index =
      typeof next === 'function' ? next(valueRef.current) : (next as number | null);
    if (valueRef.current === index) return;
    valueRef.current = index;
    // Copy: a listener may unsubscribe while it is being notified.
    for (const listener of [...listenersRef.current]) listener();
  }, []);
  const focusIndex = useSyncExternalStore(store.subscribe, store.get, store.get);
  return { focusIndex, setFocusIndex, store };
}
