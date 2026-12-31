import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import { createModuleInjector } from '../test-support/module-cache';
import en from '../locales/en/common.json';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let FirstRunDialog: typeof import('./FirstRunDialog').default;
let SettingsDialogProvider: typeof import('./SettingsDialogProvider').SettingsDialogProvider;
let dispose: () => void;

// Stand-ins for the store (read live on every render) and for main's
// "create sample location" / "upgrade sample location" channels.
interface ReduxState {
  locations: { items: { id: string; path: string }[] };
  settings: { onboarding: { firstRunDismissed: boolean } };
}
let reduxState: ReduxState;
const dispatched: { type: string; payload?: unknown }[] = [];
const sampleCalls: string[] = [];
const upgradeCalls: string[] = [];
let sampleResult: {
  status: string;
  path: string;
  locationName: string;
  fileCount: number;
  missingCount: number;
} = { status: 'cancelled', path: '', locationName: '', fileCount: 0, missingCount: 0 };
let upgradeResult: { status: string; writtenCount?: number; movedCount?: number } = {
  status: 'none',
};

const opened: { open: boolean; section: string | undefined }[] = [];
function DialogStub({ open, section }: { open: boolean; section?: string }) {
  opened.push({ open, section });
  return <div data-testid="dialog-stub">{section}</div>;
}

const freshProfile = (): ReduxState => ({
  locations: { items: [] },
  settings: { onboarding: { firstRunDismissed: false } },
});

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
  inject('react-redux', {
    useSelector: (selector: (value: unknown) => unknown) => selector(reduxState),
    useDispatch: () => (action: { type: string; payload?: unknown }) => {
      dispatched.push(action);
      return action;
    },
    useStore: () => ({ getState: () => reduxState }),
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
      setActiveLocation: async () => undefined,
    },
  });
  ({ default: FirstRunDialog } = await import('./FirstRunDialog'));
  ({ SettingsDialogProvider } = await import('./SettingsDialogProvider'));
});

afterEach(() => {
  rtl.cleanup();
  opened.length = 0;
  dispatched.length = 0;
  sampleCalls.length = 0;
  upgradeCalls.length = 0;
  sampleResult = { status: 'cancelled', path: '', locationName: '', fileCount: 0, missingCount: 0 };
  upgradeResult = { status: 'none' };
});
after(() => {
  restore();
  dispose();
});

const dismissals = () => dispatched.filter((action) => action.type === 'settings/DISMISS_FIRST_RUN');

describe('FirstRunDialog', () => {
  it('asks a profile without locations how to start, and "skip" dismisses it for good', async () => {
    reduxState = freshProfile();
    const view = rtl.render(<FirstRunDialog onAddLocation={() => undefined} />);
    view.getByRole('dialog');
    view.getByText(en.firstRunTitle);
    view.getByText(en.firstRunBody);
    view.getByTestId('first-run-option-sample');
    view.getByTestId('first-run-option-folder');
    assert.equal(dismissals().length, 0, 'nothing persisted before the user chooses');

    rtl.fireEvent.click(view.getByTestId('first-run-skip'));
    await rtl.waitFor(() => assert.ok(view.queryByRole('dialog') === null, 'dialog left the DOM'));
    assert.equal(dismissals().length, 1);
  });

  it('stays away once dismissed, and for a profile that already has a location', () => {
    reduxState = { ...freshProfile(), settings: { onboarding: { firstRunDismissed: true } } };
    const dismissedView = rtl.render(<FirstRunDialog onAddLocation={() => undefined} />);
    assert.ok(dismissedView.queryByRole('dialog') === null, 'dismissed → nothing rendered');

    rtl.cleanup();
    reduxState = {
      locations: { items: [{ id: 'loc_1', path: '/users/me/Documents' }] },
      settings: { onboarding: { firstRunDismissed: false } },
    };
    const existingView = rtl.render(<FirstRunDialog onAddLocation={() => undefined} />);
    assert.ok(existingView.queryByRole('dialog') === null, 'existing user → nothing rendered');
    assert.equal(dismissals().length, 0, 'and nothing is written to the store');
  });

  it('hands over to the add-location picker and records the dismissal', () => {
    reduxState = freshProfile();
    let added = 0;
    const view = rtl.render(<FirstRunDialog onAddLocation={() => { added += 1; }} />);

    rtl.fireEvent.click(view.getByTestId('first-run-add-location'));
    assert.equal(added, 1);
    assert.equal(dismissals().length, 1);
    assert.ok(view.queryByRole('dialog') === null, 'dialog left the DOM');
  });

  it('creates the sample library, switches to it and closes', async () => {
    reduxState = freshProfile();
    sampleResult = {
      status: 'created',
      path: '/users/me/WhaleTag Sample',
      locationName: 'WhaleTag Sample',
      fileCount: 12,
      missingCount: 0,
    };
    const view = rtl.render(<FirstRunDialog onAddLocation={() => undefined} />);

    rtl.fireEvent.click(view.getByTestId('first-run-create-sample'));
    await rtl.waitFor(() => assert.ok(view.queryByRole('dialog') === null, 'dialog left the DOM'));
    assert.deepEqual(sampleCalls, ['en']);
    const added = dispatched.find((action) => action.type === 'locations/ADD_LOCATION');
    assert.ok(added, 'ADD_LOCATION dispatched');
    assert.equal((added.payload as { path: string }).path, '/users/me/WhaleTag Sample');
    assert.equal(dismissals().length, 1);
  });

  it('keeps the choice open when the library already exists, and offers the update', async () => {
    reduxState = freshProfile();
    sampleResult = {
      status: 'exists',
      path: '/users/me/WhaleTag Sample',
      locationName: 'WhaleTag Sample',
      fileCount: 7,
      missingCount: 5,
    };
    const view = rtl.render(<FirstRunDialog onAddLocation={() => undefined} />);

    rtl.fireEvent.click(view.getByTestId('first-run-create-sample'));
    await view.findByText(
      'The sample library at /users/me/WhaleTag Sample is missing 5 sample files; they can be added back.'
    );
    assert.ok(view.getByRole('dialog'), 'still open: the user has not chosen yet');
    assert.equal(dismissals().length, 0);

    upgradeResult = { status: 'upgraded', writtenCount: 5, movedCount: 0 };
    rtl.fireEvent.click(view.getByTestId('sample-upgrade'));
    await view.findByText(
      'Sample library updated: 5 files written, 0 moved. Files you edited were left alone.'
    );
    assert.deepEqual(upgradeCalls, ['en']);
    assert.ok(view.queryByTestId('sample-upgrade') === null, 'nothing left to update');

    // "Open" is the way out: it switches to the library and dismisses.
    rtl.fireEvent.click(view.getByTestId('sample-open'));
    await rtl.waitFor(() => assert.ok(view.queryByRole('dialog') === null, 'dialog left the DOM'));
    assert.equal(dismissals().length, 1);
  });

  it('offers the tutorial only inside the settings provider', async () => {
    reduxState = freshProfile();
    const bare = rtl.render(<FirstRunDialog onAddLocation={() => undefined} />);
    assert.ok(bare.queryByTestId('first-run-open-tutorial') === null, 'no provider → no link');
    rtl.cleanup();

    const view = rtl.render(
      <SettingsDialogProvider>
        <FirstRunDialog onAddLocation={() => undefined} />
      </SettingsDialogProvider>
    );
    rtl.fireEvent.click(view.getByTestId('first-run-open-tutorial'));
    const stub = await view.findByTestId('dialog-stub');
    assert.equal(stub.textContent, 'tutorial');
    assert.equal(opened.at(-1)?.open, true);
    assert.equal(dismissals().length, 1);
  });
});
