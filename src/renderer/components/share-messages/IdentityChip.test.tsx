import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import { IdentityChip } from './IdentityChip';

let cleanupDom: (() => void) | undefined;

function renderChip(identityLocked: boolean | undefined, openChooser: () => void) {
  return render(
    <I18nextProvider i18n={i18next}>
      <IdentityChip identity="bob" identityLocked={identityLocked} openChooser={openChooser} />
    </I18nextProvider>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: { msgPostingAs: 'Posting as {{name}}', msgChangeIdentity: 'Change' } } },
  });
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('IdentityChip', () => {
  it('is a label where this computer shares the folder', () => {
    const opened: number[] = [];
    const screen = renderChip(true, () => opened.push(1));
    const chip = screen.getByTestId('share-message-identity-chip');
    screen.getByText('Posting as bob');
    assert.ok(chip.getAttribute('role') === null, 'not a control');
    assert.ok(chip.querySelector('.MuiChip-deleteIcon') === null, 'no icon to change the account');
    fireEvent.click(chip);
    assert.equal(opened.length, 0);
  });

  it('reopens the chooser where the account may be changed', () => {
    const opened: number[] = [];
    const screen = renderChip(false, () => opened.push(1));
    const chip = screen.getByTestId('share-message-identity-chip');
    assert.equal(chip.getAttribute('role'), 'button');
    const icon = chip.querySelector('.MuiChip-deleteIcon');
    assert.ok(icon !== null, 'the chip carries its edit icon');
    fireEvent.click(chip);
    fireEvent.click(icon);
    assert.equal(opened.length, 2);
  });

  it('opens the chooser as well while the share has not said where the panel stands', () => {
    const opened: number[] = [];
    const screen = renderChip(undefined, () => opened.push(1));
    const chip = screen.getByTestId('share-message-identity-chip');
    assert.equal(chip.getAttribute('role'), 'button');
    fireEvent.click(chip);
    assert.equal(opened.length, 1);
  });
});
