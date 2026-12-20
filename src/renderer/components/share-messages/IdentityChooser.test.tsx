import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let within: TestingLibrary['within'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { ShareMessagesView } from '../../../shared/share-messages';
import { IdentityChooser } from './IdentityChooser';

let cleanupDom: (() => void) | undefined;

const participants: ShareMessagesView['participants'] = [
  { name: 'alice', role: 'owner' },
  { name: 'bob', role: 'member' },
  { name: 'carol', role: 'member' },
];

function renderChooser(
  over: Partial<Omit<Parameters<typeof IdentityChooser>[0], 'participants'>> = {}
) {
  const calls = { choices: [] as string[], chosen: 0, rechoose: [] as boolean[] };
  const screen = render(
    <I18nextProvider i18n={i18next}>
      <IdentityChooser
        participants={participants}
        choice=""
        setChoice={(choice) => calls.choices.push(choice)}
        busy={false}
        identity={null}
        choose={async () => {
          calls.chosen += 1;
        }}
        setRechoose={(rechoose) => calls.rechoose.push(rechoose)}
        {...over}
      />
    </I18nextProvider>
  );
  return { screen, calls };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor, within } = await import('@testing-library/react'));
  // Keys stand for their texts.
  await i18next.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } } });
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('IdentityChooser', () => {
  it('offers the members of the share, not its owner, and sets nothing until one is picked', async () => {
    const { screen, calls } = renderChooser();
    screen.getByText('msgChooseHint');
    assert.equal((screen.getByText('msgChooseConfirm') as HTMLButtonElement).disabled, true);
    assert.ok(screen.queryByText('cancel') === null, 'nothing to step back from before an account is set');
    fireEvent.mouseDown(within(screen.getByTestId('share-message-identity')).getByRole('combobox'));
    screen.getByRole('option', { name: 'bob' });
    screen.getByRole('option', { name: 'carol' });
    assert.ok(screen.queryByRole('option', { name: 'alice' }) === null, 'the owner is not offered');
    fireEvent.click(screen.getByRole('option', { name: 'carol' }));
    await waitFor(() => assert.ok(screen.queryByRole('listbox') === null, 'the menu has left'));
    assert.deepEqual(calls.choices, ['carol']);
    assert.equal(calls.chosen, 0);
  });

  it('sets the account picked, and steps back without one', () => {
    const { screen, calls } = renderChooser({ identity: 'carol', choice: 'bob' });
    const confirm = screen.getByText('msgChooseConfirm') as HTMLButtonElement;
    assert.equal(confirm.disabled, false);
    fireEvent.click(confirm);
    assert.equal(calls.chosen, 1);
    fireEvent.click(screen.getByText('cancel'));
    assert.deepEqual(calls.rechoose, [false]);
  });

  it('keeps the button off while a change is on its way, and offers no way back before an account is set', () => {
    const { screen, calls } = renderChooser({ identity: null, choice: 'bob', busy: true });
    assert.equal((screen.getByText('msgChooseConfirm') as HTMLButtonElement).disabled, true);
    assert.ok(screen.queryByText('cancel') === null, 'no cancel without an account to keep');
    assert.equal(calls.chosen, 0);
  });
});
