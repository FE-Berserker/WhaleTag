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
let TreeNotice!: typeof import('./TreeNotice');

type NoticeProps = ComponentProps<typeof import('./TreeNotice').TreeNotice>;

function notice(overrides: Partial<NoticeProps> = {}) {
  const props: NoticeProps = {
    notice: null,
    onClose: () => {},
    ...overrides,
  };
  return mount(props);
}

function mount(props: NoticeProps) {
  return rtl.render(
    <I18nextProvider i18n={i18next}>
      <TreeNotice.TreeNotice {...props} />
    </I18nextProvider>
  );
}

function wrap(props: NoticeProps) {
  return (
    <I18nextProvider i18n={i18next}>
      <TreeNotice.TreeNotice {...props} />
    </I18nextProvider>
  );
}

/** The rendered alert, by the severity class MUI puts on it. */
function alert(view: ReturnType<Rtl['render']>): Element | null {
  return view.container.querySelector('[class*="MuiAlert-"]');
}

before(async () => {
  cleanupDom = globalJsdom();
  rtl = await import('@testing-library/react');
  i18next = (await import('i18next')).default;
  ({ I18nextProvider } = await import('react-i18next'));
  await i18next.use((await import('react-i18next')).initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: {} } },
  });
  TreeNotice = require_('./TreeNotice');
});

afterEach(() => rtl.cleanup());
// The snackbar keeps timers of its own: let them run before jsdom goes away.
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  injector.restore();
  cleanupDom?.();
});

describe('TreeNotice', () => {
  it('shows nothing while there is no notice', () => {
    const view = notice();
    assert.ok(alert(view) === null, 'no alert in the document');
    assert.equal(view.container.textContent, '');
  });

  it('shows a successful notice as a success', () => {
    const view = notice({ notice: { kind: 'success', msg: 'Path copied' } });
    const box = alert(view);
    assert.ok(box !== null, 'the notice is rendered');
    assert.match(box.className, /MuiAlert-colorSuccess/);
    assert.equal(box.textContent, 'Path copied');
  });

  it('shows a failed notice as an error', () => {
    const view = notice({ notice: { kind: 'error', msg: 'Clipboard unavailable' } });
    const box = alert(view);
    assert.ok(box !== null, 'the notice is rendered');
    assert.match(box.className, /MuiAlert-colorError/);
    assert.equal(box.textContent, 'Clipboard unavailable');
  });

  it('hands a close by the user to the owner, and goes away once the owner clears it', async () => {
    const calls: string[] = [];
    const props: NoticeProps = {
      notice: { kind: 'success', msg: 'Path copied' },
      onClose: () => calls.push('close'),
    };
    const view = mount(props);
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Close' }));
    assert.deepEqual(calls, ['close']);
    // The component is controlled: until the owner clears the notice it stays.
    assert.ok(alert(view) !== null, 'still shown until the owner clears it');
    view.rerender(wrap({ ...props, notice: null }));
    // It leaves with a transition (docs/09 §41).
    await rtl.waitFor(() => {
      assert.ok(alert(view) === null, 'gone once the owner clears it');
    });
  });
});
