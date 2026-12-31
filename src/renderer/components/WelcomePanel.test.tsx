import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import { createModuleInjector } from '../test-support/module-cache';
import en from '../locales/en/common.json';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let WelcomePanel: typeof import('./WelcomePanel').default;
let SettingsDialogProvider: typeof import('./SettingsDialogProvider').SettingsDialogProvider;
let dispose: () => void;

// Redux / IPC stand-ins for the "create sample location" shortcut: the hook
// reads `locations.items` and dispatches ADD_LOCATION; main is replaced by a
// scripted `createSampleLocation`.
const dispatched: { type: string; payload?: unknown }[] = [];
const sampleCalls: string[] = [];
const upgradeCalls: string[] = [];
let upgradeResult: { status: string; writtenCount?: number; movedCount?: number } = {
  status: 'none',
};
let sampleResult: {
  status: string;
  path: string;
  locationName: string;
  fileCount: number;
  missingCount: number;
} = {
  status: 'cancelled',
  path: '',
  locationName: '',
  fileCount: 0,
  missingCount: 0,
};

// Stand-in for the lazily loaded SettingsDialog: records the props the
// provider passes so the test can assert which section was requested.
const opened: { open: boolean; section: string | undefined }[] = [];
function DialogStub({ open, section }: { open: boolean; section?: string }) {
  opened.push({ open, section });
  return <div data-testid="dialog-stub">{section}</div>;
}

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
  inject('./SettingsDialog', { __esModule: true, default: DialogStub });
  inject('react-redux', {
    useSelector: (selector: (value: unknown) => unknown) =>
      selector({ locations: { items: [] } }),
    useDispatch: () => (action: { type: string; payload?: unknown }) => {
      dispatched.push(action);
      return action;
    },
    useStore: () => ({ getState: () => ({ locations: { items: [] } }) }),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      createSampleLocation: async (language: string) => {
        sampleCalls.push(language);
        return sampleResult;
      },
      upgradeSampleLocation: async (language: string) => {
        upgradeCalls.push(language);
        return upgradeResult;
      },
    },
  });
  ({ default: WelcomePanel } = await import('./WelcomePanel'));
  ({ SettingsDialogProvider } = await import('./SettingsDialogProvider'));
});

afterEach(() => {
  rtl.cleanup();
  opened.length = 0;
  dispatched.length = 0;
  sampleCalls.length = 0;
  upgradeCalls.length = 0;
  upgradeResult = { status: 'none' };
  sampleResult = { status: 'cancelled', path: '', locationName: '', fileCount: 0, missingCount: 0 };
});
after(() => {
  restore();
  dispose();
});

describe('WelcomePanel', () => {
  it('shows the three first-run steps and the add-location action', () => {
    let added = 0;
    const view = rtl.render(<WelcomePanel onAddLocation={() => { added += 1; }} />);
    view.getByText(en.welcomeTitle);

    const steps = Array.from(view.baseElement.querySelectorAll('ol > li'));
    assert.equal(steps.length, 3);
    assert.deepEqual(
      steps.map((li) => li.textContent?.slice(0, 1)),
      ['1', '2', '3']
    );
    for (const title of [en.welcomeStep1Title, en.welcomeStep2Title, en.welcomeStep3Title]) {
      view.getByText(title);
    }
    // Without the settings provider there is nothing to open, so no tutorial link.
    assert.ok(
      view.queryByTestId('welcome-open-tutorial') === null,
      'tutorial link must not render outside SettingsDialogProvider'
    );

    rtl.fireEvent.click(view.getByRole('button', { name: en.addLocation }));
    assert.equal(added, 1);
  });

  it('opens the tutorial section from the welcome screen when the provider is present', async () => {
    const view = rtl.render(
      <SettingsDialogProvider>
        <WelcomePanel onAddLocation={() => undefined} />
      </SettingsDialogProvider>
    );
    assert.equal(opened.length, 0);

    rtl.fireEvent.click(view.getByTestId('welcome-open-tutorial'));

    const stub = await view.findByTestId('dialog-stub');
    assert.equal(stub.textContent, 'tutorial');
    assert.equal(opened.at(-1)?.open, true);
  });

  it('creates the sample location and adds it as a location', async () => {
    sampleResult = {
      status: 'created',
      path: '/users/me/WhaleTag Sample',
      locationName: 'WhaleTag Sample',
      fileCount: 12,
      missingCount: 0,
    };
    const view = rtl.render(<WelcomePanel onAddLocation={() => undefined} />);
    assert.equal(view.queryByTestId('sample-outcome'), null);

    rtl.fireEvent.click(view.getByTestId('welcome-create-sample'));

    await view.findByText(
      'Sample library created at /users/me/WhaleTag Sample (12 files) and added to the sidebar.'
    );
    assert.deepEqual(sampleCalls, ['en']);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, 'locations/ADD_LOCATION');
    assert.equal(
      (dispatched[0].payload as { path: string }).path,
      '/users/me/WhaleTag Sample'
    );
  });

  it('stays quiet when the folder picker is cancelled', async () => {
    const view = rtl.render(<WelcomePanel onAddLocation={() => undefined} />);

    rtl.fireEvent.click(view.getByTestId('welcome-create-sample'));
    await rtl.waitFor(() => assert.equal(sampleCalls.length, 1));
    await rtl.waitFor(() =>
      assert.equal(view.getByTestId('welcome-create-sample').hasAttribute('disabled'), false)
    );
    assert.equal(dispatched.length, 0);
    assert.ok(view.queryByTestId('sample-outcome') === null, 'no feedback shown');
  });

  it('offers "Update sample content" when the existing library lacks files', async () => {
    sampleResult = {
      status: 'exists',
      path: '/users/me/WhaleTag Sample',
      locationName: 'WhaleTag Sample',
      fileCount: 7,
      missingCount: 5,
    };
    const view = rtl.render(<WelcomePanel onAddLocation={() => undefined} />);
    rtl.fireEvent.click(view.getByTestId('welcome-create-sample'));

    // The existing-library message names the number of missing files…
    await view.findByText(
      'The sample library at /users/me/WhaleTag Sample is missing 5 sample files; they can be added back.'
    );
    // …and the update shortcut is offered next to "Open".
    assert.equal(upgradeCalls.length, 0);
    upgradeResult = { status: 'upgraded', writtenCount: 5, movedCount: 0 };
    rtl.fireEvent.click(view.getByTestId('sample-upgrade'));

    await rtl.waitFor(() => assert.equal(upgradeCalls.length, 1));
    await view.findByText(
      'Sample library updated: 5 files written, 0 moved. Files you edited were left alone.'
    );
    assert.equal(
      dispatched.filter((action) => action.type === 'locations/ADD_LOCATION').length,
      1,
      'the library found is added as a location when it is not one yet'
    );
    assert.ok(view.queryByTestId('sample-upgrade') === null, 'nothing left to update');
  });
});
