import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { ComponentProps } from 'react';

import { createModuleInjector } from '../../test-support/module-cache';

type Rtl = typeof import('@testing-library/react');

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);

let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let i18next: typeof import('i18next').default;
let I18nextProvider: typeof import('react-i18next').I18nextProvider;
let TreeDialogs!: typeof import('./TreeDialogs');

const PHOTOS = 'C:\\root\\photos';
const NOTES_MD = 'C:\\root\\notes.md';

type DialogsProps = ComponentProps<typeof import('./TreeDialogs').TreeDialogs>;

function dialogs(overrides: Partial<DialogsProps> = {}) {
  const calls: string[] = [];
  const props: DialogsProps = {
    t: i18next.t,
    createKind: null,
    renameTarget: null,
    onConfirmCreate: async (name) => {
      calls.push(`create:${name}`);
    },
    onCreateClose: () => calls.push('close-create'),
    onConfirmRename: async (name) => {
      calls.push(`rename:${name}`);
    },
    onRenameClose: () => calls.push('close-rename'),
    ...overrides,
  };
  return { calls, props };
}

function mount(props: DialogsProps) {
  return rtl.render(
    <I18nextProvider i18n={i18next}>
      <TreeDialogs.TreeDialogs {...props} />
    </I18nextProvider>
  );
}

function wrap(props: DialogsProps) {
  return (
    <I18nextProvider i18n={i18next}>
      <TreeDialogs.TreeDialogs {...props} />
    </I18nextProvider>
  );
}

const dialog = (name: string) => rtl.screen.getByRole('dialog', { name });
const field = () => rtl.screen.getByLabelText<HTMLInputElement>('Name');

before(async () => {
  cleanupDom = globalJsdom();
  rtl = await import('@testing-library/react');
  i18next = (await import('i18next')).default;
  ({ I18nextProvider } = await import('react-i18next'));
  await i18next.use((await import('react-i18next')).initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          newFolder: 'New folder',
          newFile: 'New file',
          rename: 'Rename',
          name: 'Name',
          confirm: 'Confirm',
          cancel: 'Cancel',
          nameRequired: 'A name is required',
        },
      },
    },
  });
  // The prompts hold a focused input: load them after jsdom (docs/09 §41).
  TreeDialogs = require_('./TreeDialogs');
});

afterEach(() => rtl.cleanup());
// The prompt keeps timers of its own: let them run before jsdom goes away.
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  injector.restore();
  cleanupDom?.();
});

describe('TreeDialogs', () => {
  it('opens neither prompt while nothing was asked for', () => {
    const { props } = dialogs();
    mount(props);
    assert.ok(rtl.screen.queryByRole('dialog') === null, 'no prompt in the document');
  });

  it('asks for the name of a new folder in the folder that was asked for', () => {
    const { props, calls } = dialogs({ createKind: { kind: 'folder', parent: PHOTOS } });
    mount(props);
    dialog('New folder');
    assert.equal(field().value, '', 'a new folder starts without a name');
    rtl.fireEvent.change(field(), { target: { value: '2026' } });
    rtl.fireEvent.keyDown(field(), { key: 'Enter' });
    assert.deepEqual(calls, ['create:2026']);
  });

  it('asks for the name of a new file, confirmed with the button', () => {
    const { props, calls } = dialogs({ createKind: { kind: 'file', parent: PHOTOS } });
    mount(props);
    dialog('New file');
    rtl.fireEvent.change(field(), { target: { value: 'notes.md' } });
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Confirm' }));
    assert.deepEqual(calls, ['create:notes.md']);
  });

  it('cancelling the create prompt hands over nothing but the close', () => {
    const { props, calls } = dialogs({ createKind: { kind: 'folder', parent: PHOTOS } });
    mount(props);
    rtl.fireEvent.change(field(), { target: { value: 'draft' } });
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Cancel' }));
    assert.deepEqual(calls, ['close-create']);
  });

  it('prefills the rename prompt with the folder\u2019s own name and keeps the dialog open until told', async () => {
    const { props, calls } = dialogs({ renameTarget: PHOTOS });
    const view = mount(props);
    dialog('Rename');
    assert.equal(field().value, 'photos', 'only the name, not the path');
    rtl.fireEvent.change(field(), { target: { value: 'pictures' } });
    rtl.fireEvent.keyDown(field(), { key: 'Enter' });
    assert.deepEqual(calls, ['rename:pictures']);

    // The prompt does not close itself: the owner decides (a failed rename
    // is reported, and the prompt may come back).
    assert.ok(rtl.screen.queryByRole('dialog') !== null, 'still open until the owner closes it');
    view.rerender(wrap({ ...props, renameTarget: null }));
    // It leaves with a transition (docs/09 §41).
    await rtl.waitFor(() => {
      assert.ok(rtl.screen.queryByRole('dialog') === null, 'closed once the owner clears the target');
    });
  });

  it('cancelling the rename prompt closes it without renaming', () => {
    const { props, calls } = dialogs({ renameTarget: NOTES_MD });
    mount(props);
    assert.equal(field().value, 'notes.md');
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Cancel' }));
    assert.deepEqual(calls, ['close-rename']);
  });

  it('refuses an empty or blank name', () => {
    const { props, calls } = dialogs({ createKind: { kind: 'file', parent: PHOTOS } });
    mount(props);
    rtl.fireEvent.change(field(), { target: { value: '   ' } });
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Confirm' }));
    assert.deepEqual(calls, [], 'nothing is created without a name');
    rtl.screen.getByText('A name is required');
  });
});
