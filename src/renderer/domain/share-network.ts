import {
  isSameOrInsidePath,
  isValidRemoteShareName,
  parseNetworkAddress,
} from '../../shared/win-share-rules';
import type {
  SmbHost,
  ShareConnectRequest,
  ShareLocationRole,
} from '../../shared/win-share-types';

/**
 * Pure helpers for adding a network location (docs/22): a folder another
 * computer shares through Windows, opened with the account the sharing
 * person hands out. No IO here — the dialogs call `ipcApi` around these.
 */

/**
 * Window event fired after sharing was applied, so the sidebar re-reads
 * which locations take part in sharing.
 */
export const SHARE_CHANGED_EVENT = 'whaletag:share-changed';

/** `\\COMPUTER\Share` as typed into Explorer's address bar; the computer alone when no share is chosen. */
export function shareAddressText(host: string, share: string | null): string {
  return share ? `\\\\${host}\\${share}` : `\\\\${host}`;
}

/** A discovered computer by name and address; the address alone when no name was found. */
export function hostLabel(host: SmbHost): string {
  return host.name ? `${host.name} (${host.address})` : host.address;
}

/** Named computers first, each group alphabetically; stable for equal keys. */
export function sortHosts(hosts: SmbHost[]): SmbHost[] {
  return hosts
    .map((host, index) => ({ host, index }))
    .sort((a, b) => {
      if (a.host.name === null && b.host.name !== null) return 1;
      if (a.host.name !== null && b.host.name === null) return -1;
      const keyA = a.host.name ?? a.host.address;
      const keyB = b.host.name ?? b.host.address;
      const byKey = keyA.localeCompare(keyB, 'en', { sensitivity: 'base' });
      return byKey !== 0 ? byKey : a.index - b.index;
    })
    .map((entry) => entry.host);
}

/** Why Windows refused to open a share; the dialog shows one message per kind. */
export type ConnectProblem =
  | 'Credentials'
  | 'SessionConflict'
  | 'Denied'
  | 'NotFound'
  | 'Unreachable'
  | 'Account'
  | 'Unknown';

/** Windows error codes as `share:connectShare` and `share:listRemoteShares` report them. */
export function classifyConnectCode(code: number): ConnectProblem {
  switch (code) {
    case 1326:
      return 'Credentials';
    case 1219:
      return 'SessionConflict';
    case 5:
      return 'Denied';
    case 53:
    case 67:
      return 'NotFound';
    case 1231:
    case 1232:
      return 'Unreachable';
    case 86:
    case 1330:
    case 1331:
    case 1385:
    case 1907:
      return 'Account';
    default:
      return 'Unknown';
  }
}

export interface ShareCredentials {
  userName: string;
  password: string;
  /** Save the account in Windows Credential Manager so the location stays reachable. */
  remember: boolean;
}

/**
 * The request `share:connectShare` takes for the typed address, or null when
 * the address is not a computer plus a share. `force` drops sessions this
 * computer already has to the same computer under another account.
 */
export function connectRequestFor(
  address: string,
  credentials: ShareCredentials,
  force = false
): ShareConnectRequest | null {
  const parsed = parseNetworkAddress(address);
  if (!parsed?.share || !isValidRemoteShareName(parsed.share)) return null;
  return {
    host: parsed.host,
    share: parsed.share,
    userName: credentials.userName.trim(),
    password: credentials.password,
    remember: credentials.remember,
    force,
  };
}

/** Whether a share `\\host\IPC$` would be accepted: the sign-in target used to list a computer's shares. */
export const IPC_SIGNIN_SHARE = 'IPC$';

/**
 * Whether a file of the location lies in the shared folder — the files the
 * message panel in the details tray is for. Always so on somebody else's
 * share, which is the location itself. On this computer's share, only under
 * the shared folder; the paths are compared as spelled, which settles it
 * when the shared folder is recognizably the location or inside it. When
 * they are spelled differently (a short name, a mapped drive) the question
 * stays open, and the main process answers it as before.
 */
export function fileInSharedFolder(
  role: ShareLocationRole,
  locationPath: string,
  file: string
): boolean {
  if (role.kind === 'member') return true;
  const folder = role.folderPath;
  if (!isSameOrInsidePath(locationPath, folder)) return true;
  return isSameOrInsidePath(folder, file);
}
