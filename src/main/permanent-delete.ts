import path from 'path';
import { BrowserWindow, dialog } from 'electron';
import { DELETE_CANCELLED } from '../shared/trash';
import { visibleApprovalText } from './visible-text';

/**
 * Native approval for PERMANENT deletion (docs/13 §13).
 *
 * `fs:delete` with `useTrash=false` is reachable from the renderer, and the
 * in-app confirm that normally precedes it is renderer code — a compromised
 * renderer (XSS in an extension iframe, a bad state) could erase a folder tree
 * with one IPC call and no one would ever be asked. So the main process asks
 * itself, in a native dialog the renderer cannot fake or dismiss
 * programmatically, exactly the way `shell:runCommand` and `fs:openNative`
 * approve things that run code (executable-launch.ts).
 *
 * To keep it to ONE prompt per user action, the renderer may register consent
 * up front (`fs:confirmPermanentDelete`): the user answers once for the whole
 * selection, each following `fs:delete` consumes the consent for its own path,
 * and a second delete of the same path (or one from a path that was never
 * confirmed) prompts again. Consent is bound to the asking webContents, so a
 * consent given in one window is worthless in another.
 */

/** How long an unused confirmation stays valid. */
export const PERMANENT_DELETE_CONSENT_TTL_MS = 5 * 60_000;

/** Names shown in the dialog before the list is cut off with "+N more". */
const MAX_LISTED_NAMES = 8;

/** consent key → expiry (ms timestamp). Entries are single-use. */
const consents = new Map<string, number>();

function normalize(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  // Windows paths are case-insensitive: the same file reached through a
  // differently-cased spelling must match the consent that was given.
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function consentKey(senderId: number, targetPath: string): string {
  return `${senderId}\0${normalize(targetPath)}`;
}

function purgeExpired(now = Date.now()): void {
  for (const [key, expiresAt] of consents) {
    if (expiresAt <= now) consents.delete(key);
  }
}

/**
 * Records the user's approval for every target, from `senderId` only.
 * Call it only after the user actually answered the native prompt
 * (`confirmPermanentDelete`) — it grants nothing on its own except trust.
 */
export function grantPermanentDeleteConsent(
  senderId: number,
  targets: readonly string[]
): void {
  purgeExpired();
  const expiresAt = Date.now() + PERMANENT_DELETE_CONSENT_TTL_MS;
  for (const target of targets) {
    consents.set(consentKey(senderId, target), expiresAt);
  }
}

/** Test hook: clears all pending consents. */
export function resetPermanentDeleteConsentForTests(): void {
  consents.clear();
}

/** Consumes the consent for one path, if there is a live one. */
function consumeConsent(senderId: number, targetPath: string): boolean {
  const key = consentKey(senderId, targetPath);
  const expiresAt = consents.get(key);
  if (expiresAt === undefined) return false;
  consents.delete(key); // single-use, whatever the clock says
  return expiresAt > Date.now();
}

/** Native prompt listing what is about to be erased. Cancel/Escape → false. */
export async function confirmPermanentDelete(
  targets: readonly string[],
  win: BrowserWindow | null
): Promise<boolean> {
  const names = targets.map((target) => visibleApprovalText(path.basename(target)));
  const listed = names.slice(0, MAX_LISTED_NAMES);
  const more = names.length - listed.length;
  const options = {
    type: 'warning' as const,
    buttons: ['Delete permanently', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Delete permanently?',
    message:
      names.length === 1
        ? `Delete "${names[0]}" permanently? This cannot be undone.`
        : `Delete these ${names.length} items permanently? This cannot be undone.`,
    detail:
      (listed.length > 0 ? `${listed.join('\n')}${more > 0 ? `\n+${more} more` : ''}\n\n` : '') +
      'They will be erased from the disk right away and will NOT go to the ' +
      'Recycle Bin or Trash.',
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

/**
 * Gate for one permanent delete: a live consent for this path lets it
 * through; otherwise the user is asked natively and a decline rejects with
 * `Error(DELETE_CANCELLED + ': …')` so the renderer can tell the user's
 * decision from a failure.
 */
export async function authorizePermanentDelete(
  senderId: number,
  targetPath: string,
  win: BrowserWindow | null
): Promise<void> {
  if (consumeConsent(senderId, targetPath)) return;
  const approved = await confirmPermanentDelete([targetPath], win);
  if (!approved) {
    throw new Error(
      `${DELETE_CANCELLED}: the permanent delete of "${path.basename(targetPath)}" was cancelled`
    );
  }
}
