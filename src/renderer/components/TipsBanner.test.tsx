/**
 * First-run tips strip (docs/10 §18) against the real settings reducer: tips
 * rotate in order, dismissing one persists its id in `settings.tipsDismissed`,
 * and with everything dismissed the strip renders nothing.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { combineReducers, createStore } from 'redux';
import { Provider } from 'react-redux';
import settingsReducer, { initialState, type TipId } from '-/reducers/settings';
import type { ViewMode } from '../../shared/whale-meta';
import { clearCoachHighlight } from '-/hooks/useCoachHighlight';
import { createModuleInjector } from '../test-support/module-cache';
import en from '../locales/en/common.json';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let TipsBanner: typeof import('./TipsBanner').default;
let SettingsDialogProvider: typeof import('./SettingsDialogProvider').SettingsDialogProvider;
let dispose: () => void;

function makeStore(tipsDismissed: TipId[] = []) {
  return createStore(combineReducers({ settings: settingsReducer }), {
    settings: { ...initialState, tipsDismissed },
  });
}

function renderTip(store: ReturnType<typeof makeStore>, viewMode?: ViewMode) {
  return rtl.render(
    <Provider store={store}>
      <TipsBanner viewMode={viewMode} />
    </Provider>
  );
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
  ({ default: TipsBanner } = await import('./TipsBanner'));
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

describe('TipsBanner', () => {
  it('shows the first tip and rotates through the rest', () => {
    const view = renderTip(makeStore());
    const banner = view.getByTestId('tips-banner');
    assert.ok(banner.textContent?.includes(`${en.tipViewsTitle} — ${en.tipViewsBody}`));

    rtl.fireEvent.click(view.getByTestId('tips-next'));
    assert.ok(
      view
        .getByTestId('tips-banner')
        .textContent?.includes(`${en.tipPropertiesTitle} — ${en.tipPropertiesBody}`)
    );

    // Third tip, fourth tip, then the rotation wraps around.
    rtl.fireEvent.click(view.getByTestId('tips-next'));
    assert.ok(
      view.getByTestId('tips-banner').textContent?.includes(`${en.tipSearchTitle} —`),
      'third tip'
    );
    rtl.fireEvent.click(view.getByTestId('tips-next'));
    assert.ok(
      view.getByTestId('tips-banner').textContent?.includes(`${en.tipShortcutsTitle} —`),
      'fourth tip'
    );
    rtl.fireEvent.click(view.getByTestId('tips-next'));
    assert.ok(
      view.getByTestId('tips-banner').textContent?.includes(`${en.tipViewsTitle} —`),
      'wraps around to the first tip'
    );
  });

  it('dismisses into settings.tipsDismissed and starts on the first undismissed tip', () => {
    const store = makeStore();
    const view = renderTip(store);

    rtl.fireEvent.click(view.getByTestId('tips-dismiss'));
    assert.deepEqual(store.getState().settings.tipsDismissed, ['views']);
    // Same index now points at the next visible tip.
    assert.ok(view.getByTestId('tips-banner').textContent?.includes(en.tipPropertiesTitle));

    // Unmount and come back with 'views' dismissed: starts at 'properties'.
    view.unmount();
    const again = renderTip(makeStore(['views']));
    assert.ok(again.getByTestId('tips-banner').textContent?.includes(en.tipPropertiesTitle));
  });

  it('renders nothing once every tip is dismissed', () => {
    const store = makeStore(['views', 'properties', 'search']);
    const view = renderTip(store);
    assert.ok(view.getByTestId('tips-banner').textContent?.includes(en.tipShortcutsTitle));

    rtl.fireEvent.click(view.getByTestId('tips-dismiss'));
    assert.deepEqual(store.getState().settings.tipsDismissed, [
      'views',
      'properties',
      'search',
      'shortcuts',
    ]);
    assert.equal(view.queryByTestId('tips-banner'), null);
    assert.equal(view.container.childElementCount, 0);
  });

  it('exposes the full tip text as a title so a truncated line stays readable', () => {
    const view = renderTip(makeStore());
    const label = view.getByTestId('tips-banner').querySelector('[id]');
    assert.ok(label, 'tip text element rendered');
    assert.equal(label.getAttribute('title'), en.tipViewsBody);
  });

  it('"Show me" pulses the control the current tip describes', () => {
    const target = document.createElement('div');
    target.setAttribute('data-coach-target', 'view-switcher');
    document.body.appendChild(target);
    try {
      const view = renderTip(makeStore());
      assert.ok(view.queryByTestId('tips-show') !== null);
      rtl.fireEvent.click(view.getByTestId('tips-show'));
      assert.ok(target.classList.contains('whale-coach-highlight'));
      assert.ok(
        document.head.querySelector('#whale-coach-highlight-style') !== null,
        'pulse stylesheet injected'
      );
    } finally {
      target.remove();
    }
  });

  it('hides "Show me" while the control is not on screen', () => {
    const view = renderTip(makeStore());
    assert.ok(view.getByTestId('tips-banner') !== null);
    assert.ok(view.queryByTestId('tips-show') === null, 'no control → no button');
  });

  it('the shortcuts tip opens Settings on the Keyboard section', async () => {
    const view = rtl.render(
      <SettingsDialogProvider>
        <Provider store={makeStore()}>
          <TipsBanner />
        </Provider>
      </SettingsDialogProvider>
    );
    // Rotate to the fourth tip (shortcuts) — no control to pulse, it opens Settings.
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(view.getByTestId('tips-next'));
    assert.ok(view.getByTestId('tips-banner').textContent?.includes(en.tipShortcutsTitle));
    rtl.fireEvent.click(view.getByTestId('tips-show'));

    const stub = await view.findByTestId('dialog-stub');
    assert.equal(stub.textContent, 'keyboard');
  });

  it('view-specific tips join the rotation only while their view is active', () => {
    // List view (and no view at all): the four general tips only.
    const list = renderTip(makeStore(), 'list');
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(list.getByTestId('tips-next'));
    assert.ok(list.getByTestId('tips-banner').textContent?.includes(en.tipShortcutsTitle));
    assert.ok(list.getByTestId('tips-banner').textContent?.includes(en.tipBoardTitle) === false);
    list.unmount();

    // Task board: the board tip sits between search and shortcuts.
    const board = renderTip(makeStore(), 'task');
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(board.getByTestId('tips-next'));
    assert.ok(
      board.getByTestId('tips-banner').textContent?.includes(`${en.tipBoardTitle} — ${en.tipBoardBody}`)
    );
    rtl.fireEvent.click(board.getByTestId('tips-next'));
    assert.ok(board.getByTestId('tips-banner').textContent?.includes(en.tipShortcutsTitle));
    board.unmount();

    // Calendar and knowledge graph each bring their own.
    const calendar = renderTip(makeStore(), 'calendar');
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(calendar.getByTestId('tips-next'));
    assert.ok(calendar.getByTestId('tips-banner').textContent?.includes(en.tipCalendarTitle));
    calendar.unmount();
    const graph = renderTip(makeStore(), 'knowledge-graph');
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(graph.getByTestId('tips-next'));
    assert.ok(graph.getByTestId('tips-banner').textContent?.includes(en.tipGraphTitle));
  });

  it('a view switch mid-rotation lands on a valid tip', () => {
    const view = renderTip(makeStore(), 'task');
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(view.getByTestId('tips-next'));
    assert.ok(view.getByTestId('tips-banner').textContent?.includes(en.tipBoardTitle));
    // Index 3 now points past the board tip: the list has four tips again.
    view.rerender(
      <Provider store={makeStore()}>
        <TipsBanner viewMode="list" />
      </Provider>
    );
    assert.ok(view.getByTestId('tips-banner').textContent?.includes(en.tipShortcutsTitle));
  });

  it('dismissing a view tip keeps its id like the others', () => {
    const store = makeStore();
    const view = renderTip(store, 'calendar');
    for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(view.getByTestId('tips-next'));
    rtl.fireEvent.click(view.getByTestId('tips-dismiss'));
    assert.deepEqual(store.getState().settings.tipsDismissed, ['calendar']);
    // Next mount in the calendar view skips it.
    view.unmount();
    const again = renderTip(makeStore(['calendar']), 'calendar');
    assert.ok(again.getByTestId('tips-banner').textContent?.includes(en.tipViewsTitle));
  });

  it('the board tip spotlights the sub-view toggle', () => {
    const toggle = document.createElement('div');
    toggle.setAttribute('data-coach-target', 'task-subviews');
    document.body.appendChild(toggle);
    try {
      const view = renderTip(makeStore(), 'task');
      for (let i = 0; i < 3; i += 1) rtl.fireEvent.click(view.getByTestId('tips-next'));
      rtl.fireEvent.click(view.getByTestId('tips-show'));
      assert.ok(toggle.classList.contains('whale-coach-highlight'));
    } finally {
      toggle.remove();
    }
  });
});
