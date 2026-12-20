import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../test-support/module-cache';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { DirEntry, WhaleLocation } from '../../shared/ipc-types';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
let cleanupDom: (() => void) | undefined;
let Picker: typeof import('./WinShareFolderPicker').default;
/** The last mounted picker, so `afterEach` can close its dialog in place. */
let lastView: ReturnType<TestingLibrary['render']> | undefined;

/** The default listing: `C:\Media\Photos` alone has a subfolder. */
function defaultListing(dir: string): Promise<DirEntry[]> {
  return Promise.resolve(dir === 'C:\\Media\\Photos' ? [subfolder(dir, '2024')] : []);
}
let listImpl: (dir: string) => Promise<DirEntry[]> = defaultListing;
/** The folders the picker listed, in order. */
let listed: string[] = [];

const HOME: WhaleLocation = {
  id: 'loc-1',
  name: 'Home',
  path: 'C:\\Users\\me',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const MEDIA: WhaleLocation = { ...HOME, id: 'loc-2', name: 'Media', path: 'C:\\Media' };
/** Swapped by a test; the next render reads it. */
let state: { locations: { items: WhaleLocation[] } } = { locations: { items: [HOME, MEDIA] } };

function subfolder(dir: string, name: string): DirEntry {
  return {
    name,
    path: `${dir}\\${name}`,
    isDirectory: true,
    isFile: false,
    size: 0,
    modified: '',
    extension: '',
  };
}

/** The draft folder of the tests: inside the second location. */
const PHOTOS = 'C:\\Media\\Photos';

function pickerElement(open: boolean, initialPath: string | null) {
  return (
    <I18nextProvider i18n={i18next}>
      <Picker open={open} initialPath={initialPath} onCancel={() => undefined} onSelect={() => undefined} />
    </I18nextProvider>
  );
}

function openPicker(initialPath: string | null) {
  lastView = render(pickerElement(true, initialPath));
  return lastView;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          cancel: 'Cancel',
          sharePickFolderTitle: 'Choose a folder to share',
          sharePickLocation: 'Location',
          shareParentFolder: 'Up one level',
          shareSelectFolder: 'Use this folder',
          shareNoSubfolders: 'No subfolders',
          shareNoLocations: 'Add a location first.',
          shareFolderReadError: 'Could not read this folder: {{message}}',
        },
      },
    },
    interpolation: { escapeValue: false },
  });

  inject('react-redux', {
    useSelector: (selector: (value: typeof state) => unknown) => selector(state),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      listDirectory: (dir: string) => {
        listed.push(dir);
        return listImpl(dir);
      },
    },
  });

  Picker = (await import('./WinShareFolderPicker')).default;
});

afterEach(async () => {
  // Close the dialog and let it finish leaving while the jsdom window still
  // exists; a focus event fired after the teardown is an uncaught error.
  if (lastView) {
    lastView.rerender(pickerElement(false, null));
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]'), 'the dialog closed'));
    lastView = undefined;
  }
  cleanup();
  state = { locations: { items: [HOME, MEDIA] } };
  listed = [];
  listImpl = defaultListing;
});

after(() => {
  cleanupDom?.();
  restoreInjectedModules();
});

describe('WinShareFolderPicker', () => {
  it('opens on the draft folder once the locations have loaded', async () => {
    // The dialog opens before the location list arrives.
    state = { locations: { items: [] } };
    const view = openPicker('C:\\Media\\Photos');
    view.getByText('Add a location first.');
    assert.deepEqual(listed, []);

    state = { locations: { items: [HOME, MEDIA] } };
    view.rerender(pickerElement(true, PHOTOS));
    // The draft folder's location is chosen, the breadcrumb leads to it and
    // its subfolders are listed — not the first location's.
    await waitFor(() => view.getByRole('button', { name: '2024' }));
    assert.equal(view.getByRole('combobox', { name: 'Location' }).textContent, 'Media');
    view.getByText('Photos');
    assert.deepEqual(listed, [PHOTOS]);
  });

  it('sets the start once per opening: a refreshed location list does not move the user back', async () => {
    const view = openPicker(PHOTOS);
    await waitFor(() => view.getByRole('button', { name: '2024' }));

    fireEvent.click(view.getByRole('button', { name: '2024' }));
    await waitFor(() => view.getByText('No subfolders'));

    // The list refreshes (a location was added meanwhile): the walk stays.
    state = { locations: { items: [HOME, MEDIA, { ...HOME, id: 'loc-3', name: 'Extra', path: 'C:\\Extra' }] } };
    view.rerender(pickerElement(true, PHOTOS));
    view.getByText('2024');
    assert.equal(view.getByRole('combobox', { name: 'Location' }).textContent, 'Media');

    // Opened again: the start is taken from the draft folder anew.
    view.rerender(pickerElement(false, null));
    view.rerender(pickerElement(true, null));
    // Without a draft folder the first location's top folder is the start.
    await waitFor(() => assert.equal(view.getByRole('combobox', { name: 'Location' }).textContent, 'Home'));
    await waitFor(() => view.getByText('No subfolders'));
    assert.equal(view.queryByText('2024'), null);
    assert.equal(view.queryByText('Photos'), null);
  });

  it('stays empty without any location, and lists nothing', () => {
    state = { locations: { items: [] } };
    const view = openPicker(PHOTOS);
    view.getByText('Add a location first.');
    assert.equal(view.queryByRole('combobox', { name: 'Location' }), null);
    assert.deepEqual(listed, []);
  });
});
