/**
 * `useOnboardingProgress` — the one place the checklist strip and the
 * tutorial's quick start read progress from: counts locations / smart
 * collections / full-text paths plus the recorded milestones, and names the
 * next step that is not done yet.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { combineReducers, createStore, type Reducer } from 'redux';
import { Provider } from 'react-redux';
import settingsReducer, { initialState, type Milestone } from '-/reducers/settings';
import { ONBOARDING_STEPS } from './steps';

let rtl: typeof import('@testing-library/react');
let useOnboardingProgress: typeof import('./useOnboardingProgress').useOnboardingProgress;
let dispose: () => void;

const items = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `item-${i}` }));
const locationsReducer: Reducer<{ items: unknown[] }> = (state = { items: [] }, action) =>
  action.type === 'TEST/LOCATIONS' ? { items: action.payload } : state;
const savedReducer: Reducer<{ items: unknown[] }> = (state = { items: [] }, action) =>
  action.type === 'TEST/SAVED' ? { items: action.payload } : state;

interface Options {
  locations?: number;
  saved?: number;
  milestones?: Milestone[];
  fulltextPaths?: string[];
}

function makeStore(options: Options = {}) {
  return createStore(
    combineReducers({ settings: settingsReducer, locations: locationsReducer, savedsearches: savedReducer }),
    {
      settings: {
        ...initialState,
        fulltextPaths: options.fulltextPaths ?? [],
        onboarding: {
          milestones: options.milestones ?? [],
          checklistDismissed: false,
          firstRunDismissed: false,
        },
      },
      locations: { items: items(options.locations ?? 0) },
      savedsearches: { items: items(options.saved ?? 0) },
    }
  );
}

function renderProgress(store: ReturnType<typeof makeStore>) {
  const wrapper = ({ children }: { children?: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return rtl.renderHook(() => useOnboardingProgress(), { wrapper });
}

before(async () => {
  dispose = globalJsdom();
  // react-dom must load after the document exists (see SearchBar.test.tsx).
  rtl = await import('@testing-library/react');
  ({ useOnboardingProgress } = await import('./useOnboardingProgress'));
});

afterEach(() => rtl.cleanup());
after(() => dispose());

describe('useOnboardingProgress', () => {
  it('starts with nothing done and the first step next', () => {
    const { result } = renderProgress(makeStore());
    assert.equal(result.current.doneCount, 0);
    assert.equal(result.current.total, ONBOARDING_STEPS.length);
    assert.equal(result.current.next?.id, 'add-location');
    assert.equal(result.current.isDone(ONBOARDING_STEPS[0]), false);
  });

  it('derives steps from locations, collections, index paths and milestones', () => {
    const { result } = renderProgress(
      makeStore({ locations: 1, saved: 2, milestones: ['open-file', 'tag-file'], fulltextPaths: ['C:/x'] })
    );
    assert.equal(result.current.doneCount, ONBOARDING_STEPS.length);
    assert.equal(result.current.next, undefined);
    for (const step of ONBOARDING_STEPS) assert.equal(result.current.isDone(step), true, step.id);
  });

  it('names the first unfinished step, not the last', () => {
    const { result } = renderProgress(makeStore({ locations: 1, milestones: ['open-file'] }));
    assert.equal(result.current.doneCount, 2);
    assert.equal(result.current.next?.id, 'tag-file');
  });

  it('tracks store changes without a remount', () => {
    const store = makeStore();
    const { result } = renderProgress(store);
    assert.equal(result.current.doneCount, 0);
    rtl.act(() => {
      store.dispatch({ type: 'TEST/LOCATIONS', payload: items(1) });
    });
    assert.equal(result.current.doneCount, 1);
    assert.equal(result.current.next?.id, 'open-file');
  });
});
