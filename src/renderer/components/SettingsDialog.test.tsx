import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createContext } from 'react';
import { createModuleInjector } from '../test-support/module-cache';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { setThemeMode, setThemePreset } from '-/reducers/settings';

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
const dispatchCalls: unknown[] = [];
let cleanupDom: (() => void) | undefined;
let SettingsDialog: typeof import('./SettingsDialog').default;

const state = {
  settings: {
    themeMode: 'light',
    themePreset: 'whale',
    language: 'en',
    fontSize: 13,
    defaultLocationId: null,
    deleteToTrash: true,
    showHiddenFiles: false,
    showLunar: false,
    keybindings: {},
    // Stable reference: FulltextSection's selector falls back to a fresh `[]`,
    // and its effect would then re-run + setState on every render.
    fulltextPaths: [],
    tipsDismissed: [] as string[],
    onboarding: { milestones: [] as string[], checklistDismissed: false },
  },
  locations: { items: [] as { id: string; path: string }[] },
  workflow: { stages: [] },
};

/** What the ipc stub's `createSampleLocation` resolves with next. */
let sampleResult: {
  status: string;
  path: string;
  locationName: string;
  fileCount: number;
  missingCount: number;
} = { status: 'cancelled', path: '', locationName: '', fileCount: 0, missingCount: 0 };
const sampleCalls: string[] = [];
/** `navigateToInLocation(locationId, dirPath)` calls made from the tutorial. */
const navigateCalls: [string, string][] = [];

function Empty(): null {
  return null;
}

function WinShareSectionStub() {
  return <div>Windows share content</div>;
}

function renderDialog(
  section: 'general' | 'keyboard' | 'notifications' | 'share' | 'tutorial',
  onClose: () => void = () => undefined
) {
  return render(
    <I18nextProvider i18n={i18next}>
      <SettingsDialog open section={section} onClose={onClose} />
    </I18nextProvider>
  );
}

function emittedCss(): string {
  return Array.from(document.styleSheets)
    .flatMap((sheet) => {
      try {
        return Array.from(sheet.cssRules).map((rule) => rule.cssText);
      } catch {
        return [];
      }
    })
    .join('\n');
}

before(async () => {
  cleanupDom = globalJsdom();
  // Load the renderer only once the document exists (same pattern as
  // SearchBar.test.tsx): react-dom probes the environment at import time, and
  // without a DOM it decides it runs in IE8 and installs the `attachEvent`
  // input polyfill, which jsdom cannot satisfy — keydown events on text inputs
  // then throw inside React before reaching any handler.
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          settings: 'Settings',
          settingsSectionGeneral: 'General',
          settingsSectionKeyboard: 'Keyboard',
          settingsSectionShare: 'Folder sharing',
          settingsSectionTutorial: 'Tutorial',
          settingsSectionView: 'View',
          settingsSectionTags: 'Tags & Workflow',
          settingsSectionAdvanced: 'Advanced',
          settingsSectionDescGeneral:
            'Theme, language and how files behave.',
          settingsSectionDescKeyboard: 'Key bindings for the file list.',
          settingsSectionDescTutorial:
            'A short guide to locations, tags, views and where your data lives.',
          settingsSectionDescShare:
            'Share one folder with Windows file sharing.',
          tutorialTryTitle: 'Try it while you read',
          tutorialTryBody:
            'Create a sample location with tagged files to practise on.',
          tutorialCreateSample: 'Create sample location',
          tutorialShortcuts: 'Default shortcuts',
          tutorialTryInSample: 'Try it in the sample library',
          tutorialShowTipsAgain: 'Show tips again',
          tutorialShowTipsHint:
            'Brings back the tips you dismissed above the file list.',
          gettingStartedShowAgain: 'Show the checklist again',
          sampleCreated:
            'Sample library created at {{path}} ({{count}} files) and added to the sidebar.',
          sampleExists:
            'The sample library already exists at {{path}} and is left as it is.',
          sampleFailed: 'Could not create the sample library: {{message}}',
          sampleOpen: 'Open sample library',
          settingsSectionDescNotifications:
            'Remind you about tasks when WhaleTag starts.',
          settingsSearchPlaceholder: 'Search settings…',
          settingsSearchClear: 'Clear search',
          settingsSearchEmpty: 'No matching settings',
          settingsSearchResults_one: '{{count}} setting found',
          settingsSearchResults_other: '{{count}} settings found',
          keybindingsHint: 'Choose an action for each key.',
          keybindingsSearch: 'Search shortcuts…',
          resetKeybindings: 'Reset shortcuts',
          enabled: 'Enabled',
          deleteToTrash: 'Move deleted files to trash',
          showHiddenFiles: 'Show hidden files',
            smartCollections: 'Smart collections',
          showLunar: 'Show lunar calendar',
          taskReminder: 'Task reminder',
          close: 'Close',
          dark: 'Dark',
          presetMidnightPlum: 'Midnight plum',
        },
      },
    },
    interpolation: { escapeValue: false },
  });

 inject('react-redux', {
    // A real (but Provider-less) context: TutorialSection reads it to tell whether it sits
    // inside a store. Without a Provider it falls back to its static rendering.
    ReactReduxContext: createContext(null),
    useSelector: (selector: (value: typeof state) => unknown) => selector(state),
    useDispatch: () => (action: unknown) => {
      dispatchCalls.push(action);
      return action;
    },
    useStore: () => ({ getState: () => state }),
  });
  inject('-/i18n', {
    SUPPORTED_LANGUAGES: ['en', 'zh', 'zh-TW', 'ja', 'ko'],
  });
  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({
      currentLocation: null,
      navigateToInLocation: (locationId: string, dirPath: string) => {
        navigateCalls.push([locationId, dirPath]);
      },
    }),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      // The "advanced" tab renders the full-text index section, which subscribes
      // to progress and probes each path on mount.
      onIndexProgress: () => () => undefined,
      hasFulltextIndex: async () => false,
      buildFulltextIndex: async () => ({ count: 0 }),
      createSampleLocation: async (language: string) => {
        sampleCalls.push(language);
        return sampleResult;
      },
      upgradeSampleLocation: async () => ({ status: 'none' }),
    },
  });
  for (const spec of [
    './UpdateSection',
    './UserCommandsSection',
    './McpSection',
    './ExtensionsSection',
    '-/components/WorkflowManagerDialog',
  ]) {
    inject(spec, { __esModule: true, default: Empty });
  }
  inject('./WinShareSection', { __esModule: true, default: WinShareSectionStub });

  SettingsDialog = (await import('./SettingsDialog')).default;
});

afterEach(() => {
  cleanup();
  dispatchCalls.length = 0;
  sampleCalls.length = 0;
  navigateCalls.length = 0;
  sampleResult = { status: 'cancelled', path: '', locationName: '', fileCount: 0, missingCount: 0 };
  state.settings.themeMode = 'light';
  state.settings.themePreset = 'whale';
});

after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  cleanupDom?.();
  restoreInjectedModules();
});

describe('SettingsDialog accessibility', () => {
  it('names all general switches and enables smart collections for existing profiles', () => {
    const { getAllByRole, getByRole, queryByText } = renderDialog('general');

    assert.equal(getAllByRole('switch').length, 4);
    getByRole('switch', { name: 'Smart collections', checked: true });
    getByRole('switch', { name: 'Move deleted files to trash' });
    getByRole('switch', { name: 'Show hidden files' });
    getByRole('switch', { name: 'Show lunar calendar' });
    assert.equal(queryByText('Enabled'), null);
  });

  it('exposes the sections as a vertical tablist and routes to the panel', () => {
    const { getAllByRole, getByRole, getByText } = renderDialog('share');

    const tablist = getByRole('tablist', { name: 'Settings' });
    assert.equal(tablist.getAttribute('aria-orientation'), 'vertical');
    assert.equal(getAllByRole('tab').length, 12);

    const shareTab = getByRole('tab', { name: 'Folder sharing' });
    assert.equal(shareTab.getAttribute('aria-selected'), 'true');
    // Roving tabindex: only the active tab is in the page's tab order.
    assert.equal(shareTab.getAttribute('tabindex'), '0');
    assert.equal(shareTab.getAttribute('aria-controls'), 'settings-section-panel');
    const panel = getByRole('tabpanel');
    assert.equal(panel.getAttribute('id'), 'settings-section-panel');
    assert.equal(panel.getAttribute('aria-labelledby'), shareTab.id);
    getByText('Windows share content');
  });

  it('moves selection with Arrow/Home/End inside the tablist', () => {
    const view = renderDialog('general');
    const tabs = view.getAllByRole('tab');
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
    assert.equal(tabs[0].getAttribute('tabindex'), '0');
    assert.equal(tabs[1].getAttribute('tabindex'), '-1');

    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowDown' });
    // Automatic activation: focus and selection move together, so the user
    // never has to press Enter on a tab they just arrowed to.
    assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
    assert.equal(tabs[1].getAttribute('tabindex'), '0');
    assert.equal(document.activeElement, tabs[1]);

    fireEvent.keyDown(tabs[1], { key: 'End' });
    assert.equal(tabs[tabs.length - 1].getAttribute('aria-selected'), 'true');

    fireEvent.keyDown(tabs[tabs.length - 1], { key: 'Home' });
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
    assert.equal(document.activeElement, tabs[0]);

    // Wrapping in both directions keeps the list a closed loop.
    fireEvent.keyDown(tabs[0], { key: 'ArrowUp' });
    assert.equal(tabs[tabs.length - 1].getAttribute('aria-selected'), 'true');
  });

  it('names the task reminder Switch in the notifications section', () => {
    const { getByRole } = renderDialog('notifications');
    getByRole('switch', { name: 'Task reminder' });
  });

  it('names the shortcut search and emits a theme-aware focus-visible ring', () => {
    const { getByRole } = renderDialog('keyboard');
    const input = getByRole('textbox', {
      name: 'Search shortcuts…',
    }) as HTMLInputElement;

    assert.equal(input.style.outline, '');
    const css = emittedCss();
    assert.match(css, /:focus-visible/);
    assert.match(css, /outline:\s*2px solid/i);
    assert.match(css, /outline-color:\s*(?:#1976d2|rgb\(25,\s*118,\s*210\))/i);
    assert.match(css, /outline-offset:\s*2px/i);
  });
});

describe('SettingsDialog theme consistency', () => {
  it('resets a stale curated preset when choosing a classic mode', () => {
    state.settings.themeMode = 'midnight-plum';
    state.settings.themePreset = 'midnight-plum';
    const view = renderDialog('general');

    fireEvent.click(view.getByRole('radio', { name: 'Dark' }));

    assert.deepEqual(dispatchCalls, [
      setThemeMode('dark'),
      setThemePreset('whale'),
    ]);
  });
});

describe('SettingsDialog sections and search', () => {
  it('renders the active section title and description in the panel', () => {
    const { getByRole, getByText } = renderDialog('general');

    getByRole('heading', { name: 'General' });
    getByText('Theme, language and how files behave.');
  });

  it('closes from the header button', () => {
    let closed = false;
    const view = renderDialog('general', () => {
      closed = true;
    });

    fireEvent.click(view.getByRole('button', { name: 'Close' }));
    assert.equal(closed, true);
  });

  it('Escape in the search box clears the query without closing the dialog; on an empty box it closes', () => {
    let closed = 0;
    const view = renderDialog('general', () => {
      closed += 1;
    });
    const search = view.getByRole('textbox', {
      name: 'Search settings…',
    }) as HTMLInputElement;

    fireEvent.input(search, { target: { value: 'shortcut' } });
    fireEvent.keyDown(search, { key: 'Escape' });
    // The keydown bubbles to the Modal root, whose handler closes the dialog
    // on `escapeKeyDown` — the search box has to stop it while it has text.
    assert.equal(search.value, '');
    assert.equal(closed, 0, 'clearing the search must not close the dialog');

    fireEvent.keyDown(search, { key: 'Escape' });
    assert.equal(closed, 1, 'Escape on an empty search box closes the dialog');
  });

  it('filters settings by keyword and shows the matching section', () => {
    const view = renderDialog('general');
    const search = view.getByRole('textbox', { name: 'Search settings…' });

    fireEvent.input(search, { target: { value: 'shortcut' } });

    const panelText = view.baseElement.textContent ?? '';
    assert.ok(panelText.includes('1 setting found'));
    assert.ok(panelText.includes('Choose an action for each key.'));
    assert.ok(!panelText.includes('settingsAppearance'));
    assert.ok(view.baseElement.querySelector('#settings-section-panel button'));
  });

  it('reports when no setting matches the query', () => {
    const view = renderDialog('general');
    const search = view.getByRole('textbox', { name: 'Search settings…' });

    fireEvent.input(search, { target: { value: 'zzzz-no-such-setting' } });
    view.getByText('No matching settings');
  });

  it('lists the tutorial in the system group and lets it jump to related sections', () => {
    const view = renderDialog('tutorial');
    const panel = view.getByRole('tabpanel');

    view.getByRole('heading', { name: 'Tutorial' });
    assert.equal(
      view.getByRole('tab', { name: 'Tutorial' }).getAttribute('aria-selected'),
      'true'
    );
    // Four quick-start steps; the default shortcut list lives in a fold that
    // starts collapsed (and unmounted), so nothing is on screen until asked for.
    assert.equal(panel.querySelectorAll('ol > li').length, 4);
    assert.equal(panel.querySelectorAll('kbd').length, 0);
    fireEvent.click(view.getByText('Default shortcuts'));
    assert.equal(panel.querySelectorAll('kbd').length, 10);

    // The "try it" block sits above the quick-start steps; with no tip
    // dismissed yet there is nothing to bring back.
    const tryBlock = view.getByTestId('tutorial-actions');
    const firstSteps = panel.querySelector('ol');
    assert.ok(firstSteps, 'quick-start list rendered');
    assert.ok(
      Boolean(tryBlock.compareDocumentPosition(firstSteps) & Node.DOCUMENT_POSITION_FOLLOWING),
      'try-it block renders before the quick-start steps'
    );
    view.getByRole('button', { name: 'Create sample location' });
    assert.equal(
      view.getByRole('button', { name: 'Show tips again' }).hasAttribute('disabled'),
      true
    );

    // The "where to go next" buttons route through selectTab, so the target
    // tab becomes selected and the panel shows that section.
    fireEvent.click(view.getByRole('button', { name: 'Keyboard' }));
    assert.equal(
      view.getByRole('tab', { name: 'Keyboard' }).getAttribute('aria-selected'),
      'true'
    );
    view.getByRole('textbox', { name: 'Search shortcuts…' });
  });

  it('creates the sample location from the tutorial and reports the outcome', async () => {
    sampleResult = {
      status: 'created',
      path: '/users/me/WhaleTag Sample',
      locationName: 'WhaleTag Sample',
      fileCount: 12,
      missingCount: 0,
    };
    const view = renderDialog('tutorial');

    fireEvent.click(view.getByRole('button', { name: 'Create sample location' }));
    await view.findByText(
      'Sample library created at /users/me/WhaleTag Sample (12 files) and added to the sidebar.'
    );
    assert.deepEqual(sampleCalls, ['en']);
    const added = dispatchCalls.find(
      (action) => (action as { type: string }).type === 'locations/ADD_LOCATION'
    ) as { payload: { name: string; path: string } } | undefined;
    assert.ok(added, 'ADD_LOCATION dispatched');
    assert.equal(added.payload.name, 'WhaleTag Sample');
    assert.equal(added.payload.path, '/users/me/WhaleTag Sample');
  });

  it('jumps into the sample library and closes the dialog from the outcome', async () => {
    sampleResult = {
      status: 'created',
      path: '/users/me/WhaleTag Sample',
      locationName: 'WhaleTag Sample',
      fileCount: 12,
      missingCount: 0,
    };
    let closed = 0;
    const view = renderDialog('tutorial', () => {
      closed += 1;
    });
    try {
      fireEvent.click(view.getByRole('button', { name: 'Create sample location' }));
      const open = await view.findByTestId('sample-open');
      assert.equal(open.textContent, 'Open sample library');

      // The reducer would have added the location by now; the store mock
      // reads `state` live, which is what `open()` relies on.
      state.locations.items.push({ id: 'loc_sample', path: '/users/me/WhaleTag Sample' });
      fireEvent.click(open);
      const activated = dispatchCalls.find(
        (action) => (action as { type: string }).type === 'locations/SET_ACTIVE_LOCATION'
      ) as { payload: string } | undefined;
      assert.ok(activated, 'SET_ACTIVE_LOCATION dispatched');
      assert.equal(activated.payload, 'loc_sample');
      assert.equal(closed, 1, 'dialog closed so the sample library is in view');
    } finally {
      state.locations.items.length = 0;
    }
  });

  it('brings dismissed tips back from the tutorial', () => {
    state.settings.tipsDismissed = ['views'];
    try {
      const view = renderDialog('tutorial');
      const reset = view.getByRole('button', { name: 'Show tips again' });
      assert.equal(reset.hasAttribute('disabled'), false);

      fireEvent.click(reset);
      assert.ok(
        dispatchCalls.some((action) => (action as { type: string }).type === 'settings/RESET_TIPS')
      );
    } finally {
      state.settings.tipsDismissed = [];
    }
  });

  it('brings the dismissed getting-started checklist back from the tutorial', () => {
    state.settings.onboarding = {
      milestones: ['open-file'],
      checklistDismissed: true,
    };
    try {
      const view = renderDialog('tutorial');
      const reset = view.getByRole('button', { name: 'Show the checklist again' });
      assert.equal(reset.hasAttribute('disabled'), false);

      fireEvent.click(reset);
      assert.ok(
        dispatchCalls.some(
          (action) => (action as { type: string }).type === 'settings/RESET_ONBOARDING'
        )
      );
    } finally {
      state.settings.onboarding = { milestones: [], checklistDismissed: false };
    }
  });

  it('jumps from a tutorial step into the matching folder of the sample library', () => {
    assert.equal(
      renderDialog('tutorial').queryAllByText('Try it in the sample library').length,
      0,
      'nothing to try before the library is a location'
    );
    state.locations.items.push({ id: 'loc-sample', path: '/users/me/WhaleTag Sample' });
    try {
      let closed = 0;
      const view = renderDialog('tutorial', () => {
        closed += 1;
      });
      // Steps 2–4: open a file, tag a file, save a search.
      assert.equal(view.getAllByText('Try it in the sample library').length, 3);

      fireEvent.click(view.getByTestId('tutorial-try-tag-file'));
      assert.equal(closed, 1);
      assert.deepEqual(navigateCalls, [
        ['loc-sample', '/users/me/WhaleTag Sample/Reading list'],
      ]);
    } finally {
      state.locations.items.length = 0;
    }
  });
});
