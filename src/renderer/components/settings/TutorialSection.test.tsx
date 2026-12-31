import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import { combineReducers, createStore, type Reducer } from 'redux';
import { Provider } from 'react-redux';
import settingsReducer, { initialState } from '-/reducers/settings';
import { clearCoachHighlight } from '-/hooks/useCoachHighlight';
import type { SettingsSectionId } from './meta';
import en from '../../locales/en/common.json';

let rtl: typeof import('@testing-library/react');
let TutorialSection: typeof import('./TutorialSection').TutorialSection;
let sampleFolderDir: typeof import('./TutorialSection').sampleFolderDir;
let dispose: () => void;

before(async () => {
  dispose = globalJsdom();
  // react-dom must load after the document exists (see SearchBar.test.tsx).
  rtl = await import('@testing-library/react');
  const { initReactI18next } = await import('react-i18next');
  const { default: i18next } = await import('i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  ({ TutorialSection, sampleFolderDir } = await import('./TutorialSection'));
});

afterEach(() => {
  rtl.cleanup();
  clearCoachHighlight();
});
after(() => dispose());

function render(onNavigate?: (section: SettingsSectionId) => void) {
  return rtl.render(<TutorialSection onNavigate={onNavigate} />);
}

/** A stand-in for the sidebar's add-location button (the only target that
 *  exists before a location is added). */
function mountAddLocationTarget() {
  const el = document.createElement('div');
  el.setAttribute('data-coach-target', 'add-location');
  document.body.appendChild(el);
  return el;
}

describe('TutorialSection', () => {
  it('shows the four quick-start cards up front and folds concepts, privacy and shortcuts', () => {
    const view = render();
    const steps = Array.from(view.baseElement.querySelectorAll('ol > li'));
    assert.equal(steps.length, 4);
    // Each card: numbered circle, title (<p>), one-line caption body.
    const titles = steps.map((li) => li.querySelector('p')?.textContent);
    assert.deepEqual(titles, [
      en.tutorialStep1Title,
      en.tutorialStep2Title,
      en.tutorialStep3Title,
      en.tutorialStep4Title,
    ]);
    for (const body of [
      en.tutorialStep1Body,
      en.tutorialStep2Body,
      en.tutorialStep3Body,
      en.tutorialStep4Body,
    ]) {
      view.getByText(body);
    }

    // The reading material starts folded: only the headers are on screen and
    // the collapsed content is not in the DOM at all.
    const folds = ['tutorial-concepts', 'tutorial-privacy', 'tutorial-shortcuts'].map((id) =>
      view.getByTestId(id)
    );
    for (const fold of folds) {
      assert.equal(
        fold.querySelector('.MuiAccordionSummary-root')?.getAttribute('aria-expanded'),
        'false'
      );
    }
    assert.ok(view.queryByText(en.tutorialConceptLocation) === null);
    assert.ok(view.queryByText(en.tutorialPrivacyBody) === null);
    assert.ok(view.queryByText(en.actionRename) === null);

    rtl.fireEvent.click(view.getByText(en.tutorialConcepts));
    view.getByText(en.tutorialConceptLocation);
    view.getByText(en.tutorialConceptTags);
    view.getByText(en.tutorialConceptViews);
    view.getByText(en.tutorialConceptMetadata);

    rtl.fireEvent.click(view.getByText(en.tutorialPrivacy));
    view.getByText(en.tutorialPrivacyBody);

    // Every entry pairs a key cap with its action label; the two ways back
    // into help come first.
    rtl.fireEvent.click(view.getByText(en.tutorialShortcuts));
    const caps = Array.from(view.baseElement.querySelectorAll('kbd')).map(
      (kbd) => kbd.textContent
    );
    assert.deepEqual(caps, [
      en.keyF1,
      en.keyOpenSettings,
      en.keyArrowUp,
      en.keyArrowDown,
      en.keyArrowRight,
      en.keyArrowLeft,
      en.keySpace,
      en.keyEscape,
      en.keyF2,
      en.keyDelete,
    ]);
    view.getByText(en.actionOpenTutorial);
    view.getByText(en.actionOpenSettings);
    view.getByText(en.actionRename);
  });

  it('omits the "where to go next" buttons without a navigate callback', () => {
    const view = render();
    assert.ok(view.queryByText(en.tutorialNext) === null);
    // The fold headers are the only buttons left.
    const buttons = view
      .queryAllByRole('button')
      .filter((b) => b.closest('[data-testid^="tutorial-"]') === null);
    assert.equal(buttons.length, 0);
  });

  it('routes each "where to go next" button to its settings section', () => {
    const visited: SettingsSectionId[] = [];
    const view = render((section) => {
      visited.push(section);
    });
    view.getByText(en.tutorialNext);

    for (const label of [
      en.settingsSectionView,
      en.settingsSectionTags,
      en.settingsSectionKeyboard,
      en.settingsSectionAdvanced,
    ]) {
      rtl.fireEvent.click(view.getByRole('button', { name: label }));
    }
    assert.deepEqual(visited, ['view', 'tags', 'keyboard', 'advanced']);
  });

  it('offers "Show me" only with a close callback and the control on screen', () => {
    // No close callback: never offered, even with the control present.
    const target = mountAddLocationTarget();
    try {
      const plain = render();
      assert.ok(plain.queryByText(en.coachShow) === null);

      // With the callback: exactly the step whose control exists gets a button.
      let closed = 0;
      const view = rtl.render(<TutorialSection onClose={() => { closed += 1; }} />);
      const buttons = view.queryAllByText(en.coachShow);
      assert.equal(buttons.length, 1, 'only the add-location step has a target');
      assert.ok(view.queryByTestId('tutorial-show-views') === null);
      assert.ok(view.queryByTestId('tutorial-show-search') === null);

      rtl.fireEvent.click(view.getByTestId('tutorial-show-add-location'));
      assert.equal(closed, 1, 'closes the dialog first');
      assert.ok(target.classList.contains('whale-coach-highlight'), 'pulses the control');
    } finally {
      target.remove();
    }
  });

  it('hides "Show me" when the control it points at is not rendered', () => {
    const view = rtl.render(<TutorialSection onClose={() => undefined} />);
    assert.ok(view.queryByText(en.coachShow) === null);
    assert.ok(view.queryByTestId('tutorial-show-add-location') === null);
  });

  it('offers "Try it in the sample library" for the steps that work on files', () => {
    const sampleLibrary = {
      location: {
        id: 'loc-sample',
        name: 'Renamed by the user',
        path: '/users/me/WhaleTag Sample',
        type: 'local' as const,
        isReadOnly: false,
        createdAt: '',
      },
      locale: 'en' as const,
    };
    // Nothing to try without the library, or without a way to navigate.
    assert.ok(render().queryByText(en.tutorialTryInSample) === null);
    assert.ok(
      rtl
        .render(<TutorialSection sampleLibrary={sampleLibrary} onNavigateTo={() => undefined} />)
        .queryByText(en.tutorialTryInSample) === null
    );

    const calls: [string, string][] = [];
    let closed = 0;
    const view = rtl.render(
      <TutorialSection
        onClose={() => {
          closed += 1;
        }}
        sampleLibrary={sampleLibrary}
        onNavigateTo={(locationId, dirPath) => {
          calls.push([locationId, dirPath]);
        }}
      />
    );
    // Steps 2–4 only: adding a location is the one thing the library cannot show.
    assert.ok(view.queryByTestId('tutorial-try-add-location') === null);
    rtl.fireEvent.click(view.getByTestId('tutorial-try-tag-file'));
    rtl.fireEvent.click(view.getByTestId('tutorial-try-save-search'));
    assert.equal(closed, 2, 'the dialog closes before the jump');
    assert.deepEqual(calls, [
      ['loc-sample', '/users/me/WhaleTag Sample/Reading list'],
      ['loc-sample', '/users/me/WhaleTag Sample'],
    ]);
  });

  it("names the folder in the library's language, not the interface language", () => {
    const sampleLibrary = {
      location: {
        id: 'loc-sample',
        name: '示例',
        path: 'C:\\Users\\me\\WhaleTag 示例',
        type: 'local' as const,
        isReadOnly: false,
        createdAt: '',
      },
      locale: 'zh' as const,
    };
    assert.equal(sampleFolderDir(sampleLibrary, 'readingList'), 'C:\\Users\\me\\WhaleTag 示例\\待读');
    assert.equal(sampleFolderDir(sampleLibrary, 'root'), 'C:\\Users\\me\\WhaleTag 示例');
  });

  it('stays static outside a redux store: no progress markers, but names the help key', () => {
    const view = render();
    assert.ok(view.baseElement.querySelector('[data-testid^="tutorial-done-"]') === null);
    assert.ok(view.baseElement.querySelector('[data-testid^="tutorial-next-up-"]') === null);
    assert.ok(
      Array.from(view.baseElement.querySelectorAll('ol > li')).every((li) => !li.hasAttribute('data-done')),
      'no step is marked done without a store'
    );
    rtl.fireEvent.click(view.getByText(en.tutorialShortcuts));
    assert.equal(view.getByText(en.keyF1).textContent, 'F1');
    view.getByText(en.actionOpenTutorial);
  });

  it("mirrors the getting-started checklist's progress inside a store", () => {
    // One location and one smart collection, nothing opened or tagged yet:
    // steps 1 and 4 read as done and step 2 is the one to do next.
    const store = makeStore({ locations: 1, saved: 1 });
    const view = rtl.render(
      <Provider store={store}>
        <TutorialSection />
      </Provider>
    );
    const lis = Array.from(view.baseElement.querySelectorAll('ol > li'));
    assert.deepEqual(
      lis.map((li) => li.getAttribute('data-done') === 'true'),
      [true, false, false, true]
    );
    assert.deepEqual(
      lis.map((li) => li.getAttribute('data-next-up') === 'true'),
      [false, true, false, false]
    );
    assert.equal(view.getByTestId('tutorial-done-add-location').textContent, en.tutorialDone);
    assert.equal(view.getByTestId('tutorial-next-up-open-file').textContent, en.tutorialNextUp);
  });
});

// Minimal stand-ins for the two slices the progress hook counts from (same
// shape as GettingStartedStrip.test.tsx).
const items = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `item-${i}` }));
const locationsReducer: Reducer<{ items: unknown[] }> = (state = { items: [] }, action) =>
  action.type === 'TEST/LOCATIONS' ? { items: action.payload } : state;
const savedReducer: Reducer<{ items: unknown[] }> = (state = { items: [] }, action) =>
  action.type === 'TEST/SAVED' ? { items: action.payload } : state;

function makeStore(options: { locations?: number; saved?: number } = {}) {
  return createStore(
    combineReducers({ settings: settingsReducer, locations: locationsReducer, savedsearches: savedReducer }),
    {
      settings: {
        ...initialState,
        fulltextPaths: [],
        onboarding: { milestones: [], checklistDismissed: false, firstRunDismissed: false },
      },
      locations: { items: items(options.locations ?? 0) },
      savedsearches: { items: items(options.saved ?? 0) },
    }
  );
}
