import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import i18n, { ensureLanguageBundle, SUPPORTED_LANGUAGES } from './i18n';

describe('shipped translation bundles', () => {
  it('loads only supported languages and registers complete namespaces without deep merging', async (t) => {
    const add = t.mock.method(i18n, 'addResourceBundle');
    const errors = t.mock.method(console, 'error', () => undefined);
    for (const language of ['unknown', 'constructor', 'toString', '__proto__']) {
      await ensureLanguageBundle(language);
    }
    assert.equal(add.mock.calls.length, 0);
    assert.equal(errors.mock.calls.length, 0);

    for (const language of SUPPORTED_LANGUAGES) {
      await ensureLanguageBundle(language);
      await ensureLanguageBundle(language);
      assert.ok(i18n.hasResourceBundle(language, 'common'), language);
    }
    assert.equal(add.mock.calls.length, SUPPORTED_LANGUAGES.length - 1);
    for (const { arguments: args } of add.mock.calls) {
      assert.equal(args[1], 'common');
      assert.ok(!args[3], 'recursive resource merge must be disabled');
    }
  });

  it('switches languages with interpolation, plurals and a return to English', async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      await ensureLanguageBundle(language);
      await i18n.changeLanguage(language);
      assert.equal(i18n.resolvedLanguage, language);
      const bundle = i18n.getResourceBundle(language, 'common');
      assert.equal(i18n.t('addLocation'), bundle.addLocation);
      assert.equal(i18n.t('ganttLaneHidden', { count: 2 }), bundle.ganttLaneHidden_other.replace('{{count}}', '2'));
    }
    await i18n.changeLanguage('en');
    assert.equal(i18n.t('ganttLaneHidden', { count: 1 }), '1 stage hidden');
  });
});
