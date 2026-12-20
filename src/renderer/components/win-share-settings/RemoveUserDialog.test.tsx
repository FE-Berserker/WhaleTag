import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import assert from 'node:assert/strict';
import { useState } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitForElementToBeRemoved: TestingLibrary['waitForElementToBeRemoved'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { RemovingUser } from './draft';

const require_ = createRequire(__filename);
let Dialog: typeof import('./RemoveUserDialog').default;
let cleanupDom: (() => void) | undefined;

/** The dialog as the pane holds it: a removal that is confirmed removes the user and closes; cancel only closes. */
function Harness() {
  const [removing, setRemoving] = useState<RemovingUser | null>({
    key: 1,
    name: 'alice',
    shares: ['Home › Docs', 'Media › My Pics'],
  });
  const [confirmed, setConfirmed] = useState(false);
  return (
    <I18nextProvider i18n={i18next}>
      <Dialog
        removing={removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          setConfirmed(true);
          setRemoving(null);
        }}
      />
      <span data-testid="confirmed">{String(confirmed)}</span>
    </I18nextProvider>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitForElementToBeRemoved } = await import('@testing-library/react'));
  // Keys stand for their texts.
  await i18next.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } } });
  Dialog = require_('./RemoveUserDialog').default;
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('win-share-settings/RemoveUserDialog', () => {
  it('is closed while nobody is being removed', () => {
    const screen = render(
      <I18nextProvider i18n={i18next}>
        <Dialog removing={null} onClose={() => {}} onConfirm={() => {}} />
      </I18nextProvider>
    );
    assert.ok(screen.queryByRole('dialog') === null, 'nothing is asked');
    assert.ok(screen.queryByText('shareRemoveUserTitle') === null);
  });

  it('names the user and every folder they may open today', () => {
    const screen = render(<Harness />);
    screen.getByRole('dialog');
    screen.getByText('shareRemoveUserTitle');
    assert.deepEqual(
      screen.getAllByRole('listitem').map((item) => item.textContent),
      ['Home › Docs', 'Media › My Pics']
    );
    screen.getByText('shareRemoveUserBody');
    screen.getByText('shareRemoveUserKeep');
    assert.equal(screen.getByTestId('confirmed').textContent, 'false');
  });

  it('Remove confirms the removal and closes', async () => {
    const screen = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    assert.equal(screen.getByTestId('confirmed').textContent, 'true');
    await waitForElementToBeRemoved(() => screen.getByRole('dialog'));
  });

  it('Cancel closes without removing anybody', async () => {
    const screen = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    assert.equal(screen.getByTestId('confirmed').textContent, 'false');
    await waitForElementToBeRemoved(() => screen.getByRole('dialog'));
  });
});
