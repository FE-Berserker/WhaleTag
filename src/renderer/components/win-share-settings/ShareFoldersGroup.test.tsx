import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

const require_ = createRequire(__filename);
type GroupProps = ComponentProps<typeof import('./ShareFoldersGroup').default>;
let Group: typeof import('./ShareFoldersGroup').default;
let cleanupDom: (() => void) | undefined;

const HOME = 'C:\\Users\\me\\Docs';

/** What the pane was told, in order. */
interface Calls {
  add: number;
  patch: [number, { shareName?: string; folderPath?: string }][];
  remove: number[];
  copy: [string, string][];
}

function mount(overrides: Partial<GroupProps> = {}): { screen: ReturnType<typeof render>; calls: Calls } {
  // Queries look at the whole document, so an earlier mount of the same test goes first.
  cleanup();
  const calls: Calls = { add: 0, patch: [], remove: [], copy: [] };
  const screen = render(
    <I18nextProvider i18n={i18next}>
      <Group
        loaded
        shares={[{ key: 1, folderPath: HOME, shareName: 'Docs' }]}
        problems={[null]}
        folderTwice={false}
        canEdit
        labelOf={(folderPath) => folderPath}
        addressOf={(shareName) => `\\\\PC\\${shareName}`}
        copied={null}
        onAdd={() => {
          calls.add++;
        }}
        onPatch={(key, patch) => {
          calls.patch.push([key, patch]);
        }}
        onRemove={(key) => {
          calls.remove.push(key);
        }}
        onCopy={(key, text) => {
          calls.copy.push([key, text]);
        }}
        {...overrides}
      />
    </I18nextProvider>
  );
  return { screen, calls };
}

const disabled = (element: HTMLElement): boolean => (element as HTMLButtonElement).disabled;
const value = (element: HTMLElement): string => (element as HTMLInputElement).value;
/** MUI spells a sound field out as `aria-invalid="false"` rather than leaving it out. */
const invalid = (element: HTMLElement): boolean => element.getAttribute('aria-invalid') === 'true';

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  // Keys stand for their texts.
  await i18next.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } } });
  Group = require_('./ShareFoldersGroup').default;
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('win-share-settings/ShareFoldersGroup', () => {
  it('shows a shared folder with its name field, its address and the buttons around it', () => {
    const { screen } = mount();
    assert.equal(value(screen.getByLabelText(`shareName ${HOME}`)), 'Docs');
    const address = screen.getByLabelText(`sharePath ${HOME}`);
    assert.equal(value(address), '\\\\PC\\Docs');
    assert.ok((address as HTMLInputElement).readOnly, 'the address is handed out, not typed');
    screen.getByRole('button', { name: 'shareCopyAddress' });
    screen.getByRole('button', { name: `remove ${HOME}` });
    screen.getByRole('button', { name: 'shareAddFolder' });
    assert.ok(screen.queryByText('shareNoShares') === null, 'no empty note beside a row');
  });

  it('names the list as empty only once the snapshot is there, and says when a chosen folder is already on it', () => {
    mount({ shares: [], problems: [] }).screen.getByText('shareNoShares');
    assert.ok(mount({ shares: [], problems: [], loaded: false }).screen.queryByText('shareNoShares') === null);
    mount({ folderTwice: true }).screen.getByText('shareFolderTwice');
  });

  it('words a problem under its row, and marks the name field only when the name is at fault', () => {
    const wrongName = mount({ problems: ['NameInvalid'] });
    wrongName.screen.getByText('shareNameInvalid');
    assert.ok(invalid(wrongName.screen.getByLabelText(`shareName ${HOME}`)));
    const twice = mount({ problems: ['FolderTwice'] });
    twice.screen.getByText('shareFolderTwice');
    assert.ok(!invalid(twice.screen.getByLabelText(`shareName ${HOME}`)));
  });

  it('keeps every control off while the rows may not be edited', () => {
    const { screen } = mount({ canEdit: false });
    for (const name of ['shareAddFolder', 'shareCopyAddress', `remove ${HOME}`]) {
      assert.ok(disabled(screen.getByRole('button', { name })), `${name} waits`);
    }
    assert.ok((screen.getByLabelText(`shareName ${HOME}`) as HTMLInputElement).disabled);
    assert.ok((screen.getByLabelText(`sharePath ${HOME}`) as HTMLInputElement).disabled);
  });

  it('hands what is typed, copied, removed and asked for to the pane', () => {
    const { screen, calls } = mount();
    fireEvent.change(screen.getByLabelText(`shareName ${HOME}`), { target: { value: 'Docs2' } });
    assert.deepEqual(calls.patch, [[1, { shareName: 'Docs2' }]]);
    fireEvent.click(screen.getByRole('button', { name: 'shareCopyAddress' }));
    assert.deepEqual(calls.copy, [['address:1', '\\\\PC\\Docs']]);
    fireEvent.click(screen.getByRole('button', { name: `remove ${HOME}` }));
    assert.deepEqual(calls.remove, [1]);
    fireEvent.click(screen.getByRole('button', { name: 'shareAddFolder' }));
    assert.equal(calls.add, 1);
  });

  it('offers nothing to copy while the name is not one Windows would take', () => {
    const { screen } = mount({ addressOf: () => null });
    assert.ok(disabled(screen.getByRole('button', { name: 'shareCopyAddress' })));
    assert.equal(value(screen.getByLabelText(`sharePath ${HOME}`)), '');
  });

  it('names the folder as the pane says — by location, or as the full path', () => {
    const { screen } = mount({ labelOf: (folderPath) => (folderPath === HOME ? 'Home › Docs' : folderPath) });
    screen.getByLabelText('shareName Home › Docs');
    assert.ok(screen.queryByLabelText(`shareName ${HOME}`) === null);
    screen.getByRole('button', { name: 'remove Home › Docs' });
  });
});
