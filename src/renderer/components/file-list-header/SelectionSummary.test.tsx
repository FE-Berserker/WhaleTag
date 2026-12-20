import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';

type TestingLibrary = typeof import('@testing-library/react');
type ReactI18next = typeof import('react-i18next');
type SummaryModule = typeof import('./SelectionSummary');

let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let I18nextProvider: ReactI18next['I18nextProvider'];
let SelectionSummary: SummaryModule['SelectionSummary'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  const { initReactI18next } = await import('react-i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          nSelected: '{{count}} selected',
          nSelectedHidden: '{{count}} hidden by the current filter',
        },
      },
    },
    interpolation: { escapeValue: false },
  });
  ({ cleanup, render } = await import('@testing-library/react'));
  ({ I18nextProvider } = await import('react-i18next'));
  ({ SelectionSummary } = await import('./SelectionSummary'));
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

function renderSummary(selectedCount: number, hiddenSelectedCount: number) {
  return render(
    <I18nextProvider i18n={i18next}>
      <SelectionSummary
        selectedCount={selectedCount}
        hiddenSelectedCount={hiddenSelectedCount}
      />
    </I18nextProvider>
  );
}

describe('SelectionSummary', () => {
  it('counts only visible bulk-action targets and separately explains filtered selections', () => {
    const view = renderSummary(4, 6);
    assert.ok(view.getByText('4 selected'));
    assert.ok(view.getByText('6 hidden by the current filter'));
  });

  it('keeps hidden selections discoverable when no selected row is visible', () => {
    const view = renderSummary(0, 2);
    assert.ok(view.getByText('0 selected'));
    assert.ok(view.getByText('2 hidden by the current filter'));
  });

  it('renders nothing when both visible and hidden selections are empty', () => {
    const view = renderSummary(0, 0);
    assert.equal(view.queryByText(/selected/), null);
    assert.equal(view.queryByText(/hidden by/), null);
  });
});
