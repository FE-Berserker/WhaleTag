import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createRequire } from 'module';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { WinShareAccountState, WinShareStatus } from '../../../shared/win-share-types';
import { clearSharePasswords, rememberSharePassword } from '../../domain/share-credentials';
import type { AddingUser, DraftUser } from './draft';

const require_ = createRequire(__filename);
type GroupProps = ComponentProps<typeof import('./ShareUsersGroup').default>;
let Group: typeof import('./ShareUsersGroup').default;
let cleanupDom: (() => void) | undefined;

const ALICE: DraftUser = { key: 1, name: 'alice', persisted: true };
const ACCOUNT: WinShareAccountState = { name: 'alice', exists: true, enabled: true, managed: true };

function status(account: WinShareAccountState = ACCOUNT): WinShareStatus {
  return {
    platform: 'win32',
    supported: true,
    computerName: 'PC',
    config: {
      users: [{ name: 'alice' }],
      shares: [{ folderPath: 'C:\\Users\\me\\Docs', shareName: 'Docs', users: [] }],
    },
    actual: [{ path: 'C:\\Users\\me\\Docs', access: [] }],
    accounts: [account],
    error: null,
  };
}

/** What the pane was told, in order. */
interface Calls {
  beginAdd: number;
  addingChange: AddingUser[];
  cancelAdd: number;
  confirmAdd: number;
  generate: number;
  beginEdit: number[];
  editingChange: { key: number; password: string }[];
  cancelEdit: number;
  confirmPassword: number;
  copyUser: DraftUser[];
  removeUser: DraftUser[];
}

function mount(overrides: Partial<GroupProps> = {}): { screen: ReturnType<typeof render>; calls: Calls } {
  // Queries look at the whole document, so an earlier mount of the same test goes first.
  cleanup();
  const calls: Calls = {
    beginAdd: 0,
    addingChange: [],
    cancelAdd: 0,
    confirmAdd: 0,
    generate: 0,
    beginEdit: [],
    editingChange: [],
    cancelEdit: 0,
    confirmPassword: 0,
    copyUser: [],
    removeUser: [],
  };
  const screen = render(
    <I18nextProvider i18n={i18next}>
      <Group
        loaded
        users={[ALICE]}
        status={status()}
        adding={null}
        addingError={null}
        canAdd={false}
        busy={false}
        canEdit
        editing={null}
        copied={null}
        onBeginAdd={() => {
          calls.beginAdd++;
        }}
        onAddingChange={(next) => {
          calls.addingChange.push(next);
        }}
        onCancelAdd={() => {
          calls.cancelAdd++;
        }}
        onConfirmAdd={() => {
          calls.confirmAdd++;
        }}
        onGenerate={() => {
          calls.generate++;
        }}
        onBeginEdit={(key) => {
          calls.beginEdit.push(key);
        }}
        onEditingChange={(next) => {
          calls.editingChange.push(next);
        }}
        onCancelEdit={() => {
          calls.cancelEdit++;
        }}
        onConfirmPassword={() => {
          calls.confirmPassword++;
        }}
        onCopyUser={(user) => {
          calls.copyUser.push(user);
        }}
        onRemoveUser={(user) => {
          calls.removeUser.push(user);
        }}
        {...overrides}
      />
    </I18nextProvider>
  );
  return { screen, calls };
}

const disabled = (element: HTMLElement): boolean => (element as HTMLButtonElement).disabled;
/** MUI spells a sound field out as `aria-invalid="false"` rather than leaving it out. */
const invalid = (element: HTMLElement): boolean => element.getAttribute('aria-invalid') === 'true';

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  // Keys stand for their texts.
  await i18next.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } } });
  Group = require_('./ShareUsersGroup').default;
});
beforeEach(() => clearSharePasswords());
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('win-share-settings/ShareUsersGroup', () => {
  it('lists a saved user with the buttons to change the password, copy the sign-in and remove', () => {
    const { screen } = mount();
    screen.getByText('alice');
    screen.getByRole('button', { name: 'shareChangePassword' });
    screen.getByRole('button', { name: 'shareCopyUserName alice' });
    screen.getByRole('button', { name: 'remove alice' });
    screen.getByRole('button', { name: 'shareAddUser' });
    assert.ok(screen.queryByLabelText('shareUsername') === null, 'the add form is closed');
    assert.ok(screen.queryByText('shareNoUsers') === null);
  });

  it('copies the password with the name while one is known, and only the name otherwise', () => {
    const before = mount();
    before.screen.getByRole('button', { name: 'shareCopyUserName alice' });
    rememberSharePassword('alice', 'pw');
    const after = mount();
    after.screen.getByRole('button', { name: 'shareCopyUser alice' });
    assert.ok(after.screen.queryByRole('button', { name: 'shareCopyUserName alice' }) === null);
    const typed = mount({ users: [{ ...ALICE, password: 'fresh' }] });
    typed.screen.getByRole('button', { name: 'shareCopyUser alice' });
  });

  it('hands copy and remove to the pane, as the row they belong to', () => {
    const { screen, calls } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'shareCopyUserName alice' }));
    assert.deepEqual(calls.copyUser, [ALICE]);
    fireEvent.click(screen.getByRole('button', { name: 'remove alice' }));
    assert.deepEqual(calls.removeUser, [ALICE]);
  });

  it('says under a user what Windows has for their account, and that a new one waits for Apply', () => {
    mount({ status: status({ ...ACCOUNT, exists: false }) }).screen.getByText('shareAccountMissing');
    mount({ status: status({ ...ACCOUNT, enabled: false }) }).screen.getByText('shareBoardAccountDisabled');
    const pending = mount({ users: [{ key: 3, name: 'bob', persisted: false }] });
    pending.screen.getByText('sharePasswordPending');
    assert.ok(pending.screen.queryByRole('button', { name: 'shareChangePassword' }) === null);
  });

  it('keeps the buttons off while the rows may not be edited', () => {
    const { screen } = mount({ canEdit: false });
    for (const name of ['shareAddUser', 'shareChangePassword', 'shareCopyUserName alice', 'remove alice']) {
      assert.ok(disabled(screen.getByRole('button', { name })), `${name} waits`);
    }
  });

  it('names the list as empty only once the snapshot is there', () => {
    mount({ users: [] }).screen.getByText('shareNoUsers');
    assert.ok(mount({ users: [], loaded: false }).screen.queryByText('shareNoUsers') === null);
  });

  it('leaves opening the form and the password row to the pane', () => {
    const { screen, calls } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'shareAddUser' }));
    assert.equal(calls.beginAdd, 1);
    fireEvent.click(screen.getByRole('button', { name: 'shareChangePassword' }));
    assert.deepEqual(calls.beginEdit, [1]);
  });

  it('the add form: what is typed and generated reaches the pane, Add waits, Cancel closes', () => {
    const { screen, calls } = mount({ adding: { name: '', password: '' } });
    assert.ok(screen.queryByRole('button', { name: 'shareAddUser' }) === null, 'the add button gives way to the form');
    fireEvent.change(screen.getByLabelText('shareUsername'), { target: { value: 'bob' } });
    assert.deepEqual(calls.addingChange, [{ name: 'bob', password: '' }]);
    fireEvent.change(screen.getByLabelText('sharePassword'), { target: { value: 'pw' } });
    assert.deepEqual(calls.addingChange[1], { name: '', password: 'pw' });
    fireEvent.click(screen.getByRole('button', { name: 'shareGenerate' }));
    assert.equal(calls.generate, 1);
    assert.ok(disabled(screen.getByRole('button', { name: 'add' })), 'nothing sound and complete yet');
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    assert.equal(calls.cancelAdd, 1);
  });

  it('Enter inside a field of the add form confirms; on a button it presses that button', () => {
    const { screen, calls } = mount({ adding: { name: 'bob', password: 'pw' }, canAdd: true });
    fireEvent.keyDown(screen.getByLabelText('shareUsername'), { key: 'Enter' });
    assert.equal(calls.confirmAdd, 1);
    fireEvent.keyDown(screen.getByLabelText('sharePassword'), { key: 'Enter' });
    assert.equal(calls.confirmAdd, 2);
    fireEvent.keyDown(screen.getByRole('button', { name: 'cancel' }), { key: 'Enter' });
    assert.equal(calls.confirmAdd, 2, 'a button handles Enter itself');
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    assert.equal(calls.confirmAdd, 3);
  });

  it('says under the name field what is wrong with it', () => {
    const wrongName = mount({ adding: { name: 'bad name', password: '' }, addingError: 'Invalid' });
    wrongName.screen.getByText('shareUserInvalid');
    assert.ok(invalid(wrongName.screen.getByLabelText('shareUsername')));
    mount({ adding: { name: 'alice', password: '' }, addingError: 'Duplicate' }).screen.getByText('shareUserDuplicate');
    const sound = mount({ adding: { name: 'bob', password: '' } });
    assert.ok(sound.screen.queryByText('shareUserDuplicate') === null);
    assert.ok(!invalid(sound.screen.getByLabelText('shareUsername')));
  });

  it('generating is off while an apply is on its way', () => {
    const { screen } = mount({ adding: { name: '', password: '' }, busy: true });
    assert.ok(disabled(screen.getByRole('button', { name: 'shareGenerate' })));
  });

  it('the password row: what is typed reaches the pane, Save waits for a password, Enter saves, Cancel closes', () => {
    const { screen, calls } = mount({ editing: { key: 1, password: '' } });
    fireEvent.change(screen.getByLabelText('sharePassword alice'), { target: { value: 'np' } });
    assert.deepEqual(calls.editingChange, [{ key: 1, password: 'np' }]);
    assert.ok(disabled(screen.getByRole('button', { name: 'save' })), 'nothing typed yet');
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    assert.equal(calls.cancelEdit, 1);
    const typed = mount({ editing: { key: 1, password: 'np' } });
    fireEvent.keyDown(typed.screen.getByLabelText('sharePassword alice'), { key: 'Enter' });
    assert.equal(typed.calls.confirmPassword, 1);
    const save = typed.screen.getByRole('button', { name: 'save' });
    assert.ok(!disabled(save));
    fireEvent.click(save);
    assert.equal(typed.calls.confirmPassword, 2);
  });

  it('draws the password row only under the user it belongs to', () => {
    const { screen } = mount({
      users: [ALICE, { key: 2, name: 'bob', persisted: true }],
      editing: { key: 2, password: '' },
    });
    screen.getByLabelText('sharePassword bob');
    assert.ok(screen.queryByLabelText('sharePassword alice') === null);
  });
});
