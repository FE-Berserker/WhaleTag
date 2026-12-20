import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import { ChipDropHint } from './ChipDropHint';

let cleanupDom: (() => void) | undefined;

/**
 * Every rule that was laid down, as the text of a style element or as a rule
 * a style sheet took through `insertRule` — a style sheet reads the same
 * either way, its text does not.
 */
function rules(): string[] {
  return [...document.querySelectorAll('style')].flatMap((style) => [
    style.textContent ?? '',
    ...(style.sheet ? [...style.sheet.cssRules].map((rule) => rule.cssText) : []),
  ]);
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: { dropToMessage: 'Message {{name}}' } } },
  });
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('ChipDropHint', () => {
  it('says whose turn it is to be written to, out of the way of the pointer', () => {
    const screen = render(
      <I18nextProvider i18n={i18next}>
        <ChipDropHint chipName="alice" />
      </I18nextProvider>
    );
    const sheet = screen.getByTestId('share-message-drop-hint');
    screen.getByText('Message alice');
    // Decorative for assistive technology: the field keeps the say.
    assert.equal(sheet.getAttribute('aria-hidden'), 'true');
    // Out of the way of the pointer, by the rule of the sheet's own class.
    const cls = [...sheet.classList].find((name) => name.startsWith('css-'));
    assert.ok(cls !== undefined, 'the sheet carries the class of its styles');
    const own = new RegExp(`\\.${cls}\\s*\\{`);
    const ruled = rules().find((text) => own.test(text));
    assert.ok(ruled !== undefined, 'the rule of that class is in a style sheet');
    assert.match(ruled, /pointer-events:\s*none/);
  });
});
