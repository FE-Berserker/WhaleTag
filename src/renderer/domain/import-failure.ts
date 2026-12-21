import type { TFunction } from 'i18next';

/**
 * Turn one failed copy, as `fs:importExternal` reports it — the message of
 * the Node error the copy threw (see `importExternal` in
 * `main/services/fs-write`) — into a sentence the user can act on.
 *
 * Found with a real drag into a Kanban column (docs/19 P3-38): the toast read
 * `EBUSY: resource busy or locked, copyfile 'C:\…\drop-source\locked.txt' ->
 * 'C:\…\fixture\locked.txt'` — an errno, a syscall and two full paths, in a
 * toast one line tall. What the user needs is the file and the cause.
 *
 * Pure: the errno → key mapping is a table, `t` is injected, and anything the
 * table does not know passes through unchanged, so a message that is already
 * user-facing (the handler's own refusals) is never mangled.
 */

/** errno codes → the locale key that explains the cause. */
const REASON_KEYS: Readonly<Record<string, string>> = {
  EBUSY: 'importReasonBusy',
  EACCES: 'importReasonPermission',
  EPERM: 'importReasonPermission',
  ENOENT: 'importReasonMissing',
  ENOSPC: 'importReasonDiskFull',
  EDQUOT: 'importReasonDiskFull',
  // Node's own code when `fs.cp` finds the destination already there
  // (`errorOnExist`); its message names no path, so it stays as it is.
  ERR_FS_CP_EEXIST: 'importReasonExists',
  EEXIST: 'importReasonExists',
};

/** The errno a Node error message starts with, when there is one. */
function codeOf(message: string): string | null {
  const match = /^([A-Z][A-Z0-9_]+): /.exec(message);
  return match ? match[1] : null;
}

/**
 * The file Node quotes into an fs error. `copyfile 'src' -> 'dest'` names the
 * source first — the file the user dragged; a syscall with a single path
 * names the file it was working on. Taken between the first quote and the
 * last, so an apostrophe inside a file name does not cut the path short.
 */
function sourcePathOf(message: string): string | null {
  const arrow = message.indexOf("' -> '");
  const first = message.indexOf("'");
  const last = message.lastIndexOf("'");
  if (first < 0 || last <= first) return null;
  return message.slice(first + 1, arrow >= 0 ? arrow : last);
}

/** `C:\a\b.txt`, `/a/b.txt` and a bare name all give `b.txt`. */
function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

/**
 * A human reason for one failed copy: the localized cause naming the file,
 * or the original message when neither the errno nor the file is known.
 */
export function describeImportFailure(
  message: string,
  t: TFunction
): string {
  const key = REASON_KEYS[codeOf(message) ?? ''];
  const source = key ? sourcePathOf(message) : null;
  if (!key || !source) return message;
  return t(key, { name: baseName(source) });
}
