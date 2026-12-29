/**
 * Maximum number of recursive entries displayed. Desktop IPC may return
 * one additional entry to distinguish truncation from an exact fit.
 *
 * Defensive cap: a 100k+ file engineering root (e.g. `node_modules`) would
 * otherwise produce IPC payloads and renderer allocations that freeze the UI.
 *
 * Both layers need the number, which is why it lives in `shared`:
 * - the main process truncates the scan (`listDirectoryRecursive` in
 *   `src/main/services/fs-read.ts`), so a pathological tree can never push a
 *   100k-entry IPC payload at the renderer (plan §H.24 R7);
 * - the renderer decides when the result is a sample rather than the whole
 *   tree and surfaces the `recursiveEntriesTruncated` banner
 *   (`src/renderer/domain/recursive-entries.ts`,
 *   `src/renderer/hooks/DirectoryContentContextProvider.tsx`).
 *
 * It used to be declared twice — once per layer — so the two could drift
 * silently: the main process would truncate at one number while the banner
 * claimed another. Keep the single definition here.
 *
 * The number is a starting point and may be tuned; tag-chip / file-cell
 * virtual scrolling (react-window v2) keeps the rendered DOM count bounded
 * regardless, so 10k is a safe upper bound for one scan.
 */
export const MAX_RECURSIVE_ENTRIES = 10000;

/**
 * Maximum number of entries displayed in the flat directory list.
 *
 * The recursive cap above bounds a whole tree, but a single directory holding
 * 100k files used to go through unbounded: one `stat` per entry on the main
 * process plus a 100k-entry structured-clone payload for the renderer. The
 * renderer asks for `MAX_DIRECTORY_ENTRIES + 1` visible entries. The last
 * one signals truncation and is discarded before metadata reads and display.
 *
 * Same number for both layers for the same reason as the recursive cap: the
 * main process truncates by it and the renderer prints it in the banner, and
 * two definitions could drift apart silently.
 */
export const MAX_DIRECTORY_ENTRIES = 10000;

/** Above this many distinct direct children, a fresh listing is safer. */
export const MAX_DIRECTORY_CHANGES = 128;
