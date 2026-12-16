/**
 * `fs:delete` rejects with `Error(TRASH_UNAVAILABLE + ': …')` when the caller
 * asked for the Recycle Bin but the target's volume has none (Windows: network
 * shares and removable drives). Electron's `shell.trashItem` would NOT fail
 * there — it deletes permanently and resolves — so main refuses up front and
 * the renderer offers a permanent delete behind an explicit confirm instead.
 * The renderer matches with `message.startsWith(TRASH_UNAVAILABLE)` (same
 * convention as `COMMAND_PATH_BLOCKED` in shell-types.ts).
 */
export const TRASH_UNAVAILABLE = 'TRASH_UNAVAILABLE';

/**
 * `fs:delete` with `useTrash=false` rejects with
 * `Error(DELETE_CANCELLED + ': …')` when the user declined the native
 * permanent-delete prompt (main asks itself whenever the path was not
 * confirmed through `confirmPermanentDelete` first — docs/13). Matched with
 * `message.startsWith(DELETE_CANCELLED)`.
 */
export const DELETE_CANCELLED = 'DELETE_CANCELLED';
