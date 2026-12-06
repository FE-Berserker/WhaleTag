/**
 * One process-wide collator for file names.
 *
 * `a.localeCompare(b, undefined, { sensitivity: 'base' })` is specified as
 * `new Intl.Collator(undefined, { sensitivity: 'base' }).compare(a, b)`: it
 * builds a fresh collator for every single comparison. Sorting a 10 000-entry
 * directory that way costs about 395 ms on the main thread, against about
 * 7 ms with a shared instance — and the directory watcher re-sorts the same
 * listing on every change burst. The results are identical; only the
 * allocation is gone.
 *
 * Lives in `shared/` so the main process (`fs:listDirectory`), the renderer
 * (`DirectoryContentContextProvider`) and anything else that orders names
 * agree on one order.
 */

const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });

/**
 * Locale-aware, case-insensitive name order — the same result as
 * `a.localeCompare(b, undefined, { sensitivity: 'base' })`, which compares
 * base letters only (so `é` sorts with `e`).
 */
export function compareNames(a: string, b: string): number {
  return NAME_COLLATOR.compare(a, b);
}
