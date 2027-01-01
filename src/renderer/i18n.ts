import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from '-/locales/en/common.json';
import { isSupportedLanguage, SUPPORTED_LANGUAGES, type SupportedLanguage } from './supported-languages';

export { SUPPORTED_LANGUAGES, type SupportedLanguage };

/**
 * i18next setup. Only the fallback bundle (`en`) is bundled inline; every
 * other shipped language is a separate chunk that is fetched on demand (see
 * `ensureLanguageBundle`), so the first screen does not carry four languages
 * the user may never open. To add a language: create locales/<lng>/common.json
 * and register a loader below + list the code in supported-languages.ts.
 * Plural forms follow i18next v4 suffixes (`_one`/`_other`/...); ja/ko/zh*
 * only need `_other`. scripts/check-locales.test.ts enforces key parity with
 * `en`.
 */
// `satisfies` fails to compile when a listed language has no loader.
const LOADERS = {
  // `webpackChunkName` gives every bundle its own chunk; without it webpack
  // folds all four into one, so a Chinese user would download Japanese,
  // Korean and Traditional Chinese as well.
  zh: () => import(/* webpackChunkName: "locale-zh" */ '-/locales/zh/common.json'),
  'zh-TW': () =>
    import(/* webpackChunkName: "locale-zh-TW" */ '-/locales/zh-TW/common.json'),
  ja: () => import(/* webpackChunkName: "locale-ja" */ '-/locales/ja/common.json'),
  ko: () => import(/* webpackChunkName: "locale-ko" */ '-/locales/ko/common.json'),
} satisfies Record<Exclude<SupportedLanguage, 'en'>, () => Promise<{ default: unknown }>>;

/** Bundles that are already registered with i18next (`en` ships inline). */
const loadedLanguages = new Set<string>(['en']);

/**
 * Make sure the `common` bundle for `language` is registered with i18next.
 * Resolves immediately for `en` and for anything already loaded; otherwise it
 * fetches the chunk, calls `addResourceBundle` and resolves once `t()` can
 * answer in that language. A failed fetch is reported and left to i18next's
 * fallback (`en`) — the caller must not be left waiting on a broken promise.
 */
export async function ensureLanguageBundle(language: string): Promise<void> {
  if (!isSupportedLanguage(language) || language === 'en' || loadedLanguages.has(language)) return;
  const loader = LOADERS[language];
  try {
    const mod = await loader();
    const bundle = mod.default as Record<string, unknown>;
    if (typeof bundle === 'object' && bundle !== null) {
      // Every shipped locale supplies a complete namespace. No recursive
      // merge of resource keys is needed, even when the profile changes language.
      i18n.addResourceBundle(language, 'common', bundle);
    }
  } catch (error) {
    // A broken chunk (or an offline update) must not take the UI down: the
    // strings simply stay in the fallback language and the error is logged.
    console.error(`i18n: failed to load the "${language}" bundle`, error);
  } finally {
    // Remember the attempt even on failure so a missing chunk is not
    // re-fetched on every render; a later `changeLanguage` to the same
    // language will not retry either. The next app start retries.
    loadedLanguages.add(language);
  }
}

void i18n.use(initReactI18next).init({
  resources: { en: { common: en } },
  supportedLngs: [...SUPPORTED_LANGUAGES],
  lng: 'en',
  fallbackLng: 'en',
  defaultNS: 'common',
  ns: ['common'],
  interpolation: {
    escapeValue: false, // React already escapes.
  },
});

export default i18n;
