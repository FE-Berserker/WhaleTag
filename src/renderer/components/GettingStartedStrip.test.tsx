/**
 * Getting-started checklist strip (docs/10 §18) against the real settings
 * reducer: progress derives from locations / smart collections / full-text
 * paths plus the two persisted milestones, the next step offers its action
* (add-location callback, "Show me" pulse, Settings › Advanced), the popover
 * lists every step, dismissing persists, and a finished or dismissed checklist
 * takes no space.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { combineReducers, createStore, type Reducer } from 'redux';
import { Provider } from 'react-redux';
import settingsReducer, { initialState, type Milestone } from '-/reducers/settings';
import { clearCoachHighlight } from '-/hooks/useCoachHighlight';
import { createModuleInjector } from '../test-support/module-cache';
import en from '../locales/en/common.json';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let GettingStartedStrip: typeof import('./GettingStartedStrip').default;
let SettingsDialogProvider: typeof import('./SettingsDialogProvider').SettingsDialogProvider;
let dispose: () => void;

interface Options {
  locations?: number;
  saved?: number;
  milestones?: Milestone[];
  dismissed?: boolean;
  fulltextPaths?: string[];
}

// Minimal stand-ins for the two slices the strip reads counts from.
const items = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `item-${i}` }));
const locationsReducer: Reducer<{ items: unknown[] }> = (state = { items: [] }, action) =>
  action.type === 'TEST/LOCATIONS' ? { items: action.payload } : state;
const savedReducer: Reducer<{ items: unknown[] }> = (state = { items: [] }, action) =>
  action.type === 'TEST/SAVED' ? { items: action.payload } : state;

function makeStore(options: Options = {}) {
  return createStore(
    combineReducers({ settings: settingsReducer, locations: locationsReducer, savedsearches: savedReducer }),
    {
      settings: {
        ...initialState,
        fulltextPaths: options.fulltextPaths ?? [],
        onboarding: {
          milestones: options.milestones ?? [],
          checklistDismissed: options.dismissed ?? false,
          firstRunDismissed: false,
        },
      },
      locations: { items: items(options.locations ?? 0) },
      savedsearches: { items: items(options.saved ?? 0) },
    }
  );
}

function renderStrip(store: ReturnType<typeof makeStore>, onAddLocation?: () => void) {
  return rtl.render(
    <Provider store={store}>
      <GettingStartedStrip onAddLocation={onAddLocation} />
    </Provider>
  );
}

function text(view: ReturnType<typeof renderStrip>): string {
  return view.getByTestId('getting-started').textContent ?? '';
}

// Store dispatches outside a React event are batched into a microtask, so
// wrap them the way a user-triggered dispatch would be.
function dispatchInAct(
  store: ReturnType<typeof makeStore>,
  action: { type: string; payload?: unknown }
) {
  return rtl.act(async () => {
    store.dispatch(action);
  });
}

// Stand-in for the lazily loaded SettingsDialog (see WelcomePanel.test.tsx).
function DialogStub({ section }: { section?: string }) {
  return <div data-testid="dialog-stub">{section}</div>;
}

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  const { initReactI18next } = await import('react-i18next');
  const { default: i18next } = await import('i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  inject('./SettingsDialog', { __esModule: true, default: DialogStub });
  ({ default: GettingStartedStrip } = await import('./GettingStartedStrip'));
  ({ SettingsDialogProvider } = await import('./SettingsDialogProvider'));
});

afterEach(() => {
  rtl.cleanup();
  clearCoachHighlight();
  document.head.querySelector('#whale-coach-highlight-style')?.remove();
});
after(() => {
  restore();
  dispose();
});

describe('GettingStartedStrip', () => {
  it('starts at 0 of 5 and hands the first step to the host', () => {
    const calls: string[] = [];
    const view = renderStrip(makeStore(), () => calls.push('add'));
    assert.ok(text(view).includes(`${en.gettingStartedTitle} · 0 of 5 done`));
    assert.ok(text(view).includes(`Next: ${en.gettingStartedAddLocation}`));

    rtl.fireEvent.click(view.getByTestId('getting-started-act-add-location'));
    assert.deepEqual(calls, ['add']);
  });

  it('derives progress from state and milestones, and closes out when everything is done', async () => {
    const store = makeStore({ locations: 1, fulltextPaths: ['/docs'] });
    const view = renderStrip(store);
    assert.ok(text(view).includes('2 of 5 done'), text(view));
    assert.ok(text(view).includes(`Next: ${en.gettingStartedOpenFile}`));

    await dispatchInAct(store, { type: 'TEST/SAVED', payload: items(1) });
    await dispatchInAct(store, { type: 'settings/MARK_MILESTONE', payload: 'tag-file' });
    assert.ok(text(view).includes('4 of 5 done'), text(view));
    // Order matters: the first undone step is next, not the latest touched one.
    assert.ok(text(view).includes(`Next: ${en.gettingStartedOpenFile}`));

    await dispatchInAct(store, { type: 'settings/MARK_MILESTONE', payload: 'open-file' });
    // Finished: the checklist strip gives way to a single closing row rather
    // than vanishing without a word.
    assert.ok(view.queryByTestId('getting-started') === null, 'finished → no checklist strip');
    const done = view.getByTestId('getting-started-done');
    assert.ok(done.textContent?.includes(en.gettingStartedDone));
    assert.ok(
      view.queryByTestId('getting-started-open-tutorial') === null,
      'no tutorial button outside the settings provider'
    );

    rtl.fireEvent.click(view.getByTestId('getting-started-dismiss'));
    assert.ok(view.queryByTestId('getting-started-done') === null, 'closing the row persists');
    assert.equal(store.getState().settings.onboarding.checklistDismissed, true);

    // The reset clears the milestones (and the dismissal), so the checklist
    // is back with only the state-derived steps ticked.
    await dispatchInAct(store, { type: 'settings/RESET_ONBOARDING' });
    assert.ok(view.queryByTestId('getting-started-done') === null, 'closing row gone');
    assert.ok(text(view).includes('3 of 5 done'), text(view));
    assert.ok(text(view).includes(`Next: ${en.gettingStartedOpenFile}`));
  });

  it('lists every step with its state in the popover', async () => {
    const view = renderStrip(makeStore({ locations: 1 }));
    assert.ok(view.queryByTestId('getting-started-add-location') === null, 'popover closed');

    rtl.fireEvent.click(view.getByTestId('getting-started-toggle'));
    assert.equal(view.getByTestId('getting-started-add-location').dataset.done, 'true');
    assert.equal(view.getByTestId('getting-started-open-file').dataset.done, 'false');
    assert.equal(view.getByTestId('getting-started-build-index').dataset.done, 'false');
    assert.ok(view.getByTestId('getting-started-build-index').textContent?.includes(en.gettingStartedBuildIndexHint));
    assert.ok(view.getByTestId('getting-started-tag-file').textContent?.includes(en.gettingStartedTagFile));

    rtl.fireEvent.click(view.getByTestId('getting-started-toggle'));
    // MUI Popover animates out; wait for it to leave the DOM like any dialog.
    await rtl.waitFor(() => {
      assert.ok(view.queryByTestId('getting-started-add-location') === null, 'toggle closes');
    });
  });

  it('pulses the control the next step describes', () => {
    const view = rtl.render(
      <>
        <div data-coach-target="view-switcher" data-testid="control" />
        <Provider store={makeStore({ locations: 1 })}>
          <GettingStartedStrip />
        </Provider>
      </>
    );
    const control = view.getByTestId('control');
    assert.ok(!control.classList.contains('whale-coach-highlight'));

    rtl.fireEvent.click(view.getByTestId('getting-started-act-open-file'));
    assert.ok(control.classList.contains('whale-coach-highlight'));
  });

  it('opens Settings › Advanced for the full-text step', async () => {
    const view = rtl.render(
      <SettingsDialogProvider>
        <Provider store={makeStore({ locations: 1, saved: 1, milestones: ['open-file', 'tag-file'] })}>
          <GettingStartedStrip />
        </Provider>
      </SettingsDialogProvider>
    );
    assert.ok(text(view).includes(`Next: ${en.gettingStartedBuildIndex}`));

    rtl.fireEvent.click(view.getByTestId('getting-started-act-build-index'));
    const stub = await view.findByTestId('dialog-stub');
    assert.equal(stub.textContent, 'advanced');
  });

  it('offers the tutorial on the closing row', async () => {
    const view = rtl.render(
      <SettingsDialogProvider>
        <Provider
          store={makeStore({
            locations: 1,
            saved: 1,
            fulltextPaths: ['/docs'],
            milestones: ['open-file', 'tag-file'],
          })}
        >
          <GettingStartedStrip />
        </Provider>
      </SettingsDialogProvider>
    );
    rtl.fireEvent.click(view.getByTestId('getting-started-open-tutorial'));
    const stub = await view.findByTestId('dialog-stub');
    assert.equal(stub.textContent, 'tutorial');
  });

  it('dismissing persists and the strip stays gone', async () => {
    const store = makeStore();
    const view = renderStrip(store);
    rtl.fireEvent.click(view.getByTestId('getting-started-dismiss'));
    assert.ok(view.queryByTestId('getting-started') === null);
    assert.equal(store.getState().settings.onboarding.checklistDismissed, true);

    await dispatchInAct(store, { type: 'TEST/LOCATIONS', payload: items(1) });
    assert.ok(view.queryByTestId('getting-started') === null, 'still dismissed');

    await dispatchInAct(store, { type: 'settings/RESET_ONBOARDING' });
    assert.ok(view.getByTestId('getting-started') !== null, 'reset brings it back');
    assert.ok(text(view).includes('1 of 5 done'));
  });
});
