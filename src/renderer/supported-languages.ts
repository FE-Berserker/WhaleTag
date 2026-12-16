/**
 * UI languages Whale ships, as a runtime list. Lives in a module with no
 * imports of its own so the settings reducer can validate a persisted
 * language without pulling i18next and every locale bundle into its module
 * graph (the reducer runs in tests and in the rehydration path long before
 * any string is rendered).
 *
 * `i18n.ts` registers a resource bundle per entry and re-exports both the
 * list and the type; adding a language means a new `locales/<lng>` folder
 * plus one entry here.
 */
export const SUPPORTED_LANGUAGES = ['en', 'zh', 'zh-TW', 'ja', 'ko'] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

const SUPPORTED_LANGUAGE_SET: ReadonlySet<unknown> = new Set(SUPPORTED_LANGUAGES);

/** True when `value` is one of the shipped language codes. */
export function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return SUPPORTED_LANGUAGE_SET.has(value);
}
