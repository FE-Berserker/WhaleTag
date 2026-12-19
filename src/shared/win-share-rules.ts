import { isValidMentionName } from './share-messages';
import type { WinShareDescriptor } from './win-share-types';

/**
 * Pure validation rules shared by the renderer (instant feedback in the
 * settings form) and the main process (the authoritative check before a
 * `share:apply` reaches Windows). Keep both call sites on these functions so
 * the form can never accept what main will refuse.
 */

/** Windows limits a share name to 80 characters and forbids these: `\ / ] [ : | < > + = ; , * ? "`. */
export const SHARE_NAME_MAX_LENGTH = 80;
// eslint-disable-next-line no-control-regex -- a control character in a share name is never meant for Windows
const SHARE_NAME_RE = /^[^\\/[\]:|<>+=;,*?"\x00-\x1f\x7f-\x9f]{1,80}$/;
/** Administrative shares Windows owns; a user share must not collide with them. */
const RESERVED_SHARE_NAMES = new Set(['admin$', 'c$', 'ipc$', 'print$']);

/** Windows limits a local account name to 20 characters and forbids these: `"/\[]:;|=,+*?<>`. */
export const ACCOUNT_NAME_MAX_LENGTH = 20;
/**
 * Beyond what Windows forbids: no whitespace and no `@`, because a user is
 * addressed by writing `@name` (a name with a space in it could never be
 * mentioned), and no control character (C0, DEL, C1) — PowerShell fails on
 * those where the form would let them through.
 */
// eslint-disable-next-line no-control-regex -- a control character in an account name is never meant for Windows
const ACCOUNT_NAME_RE = /^[^"/\\[\]:;|=,+*?<>\s@\x00-\x1f\x7f-\x9f]{1,20}$/;
const RESERVED_ACCOUNT_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/** A share name may not end in `$` (that hides it from the network list). */
export function isValidShareName(name: string): boolean {
  return (
    SHARE_NAME_RE.test(name) &&
    name.trim().length > 0 &&
    !name.endsWith('$') &&
    !RESERVED_SHARE_NAMES.has(name.toLowerCase())
  );
}

/** Account names may not end in a dot either (Windows strips it, which would change the name). */
export function isValidAccountName(name: string): boolean {
  return (
    ACCOUNT_NAME_RE.test(name) &&
    !name.endsWith('.') &&
    !RESERVED_ACCOUNT_NAMES.has(name.toLowerCase())
  );
}

/** One line of at most `max` characters without control characters: a display text read from a file. */
export function isPlainLine(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    // eslint-disable-next-line no-control-regex -- the pattern is the point: no control character may reach the UI
    !/[\x00-\x1f\x7f-\x9f]/.test(value)
  );
}

/**
 * Default share name for a folder: its last path segment with every forbidden
 * character replaced by `_`, trimmed to the limit; `Share` when nothing is
 * left. Works on Windows and POSIX separators so it can be unit-tested
 * anywhere.
 */
export function suggestShareName(folderPath: string): string {
  const base = folderPath.split(/[\\/]/).filter(Boolean).pop() ?? '';
  let name = base.replace(/[\\/[\]:|<>+=;,*?"]/g, '_').slice(0, SHARE_NAME_MAX_LENGTH);
  name = name.replace(/^ +/, '');
  while (name.endsWith('$') || name.endsWith(' ') || name.endsWith('.')) {
    name = name.slice(0, -1);
  }
  return name || 'Share';
}

/** Schema marker of {@link WinShareDescriptor}. */
export const SHARE_DESCRIPTOR_SCHEMA = 'whaletag-share/1';

/** `\\COMPUTER\share`, the address a user types or pastes. */
export function shareAddress(computerName: string, shareName: string): string {
  return `\\\\${computerName}\\${shareName}`;
}

const HOST_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/;

/** A NetBIOS or DNS host name, or an IPv4 address. */
export function isValidHostName(host: string): boolean {
  return HOST_NAME_RE.test(host);
}

/**
 * A share name as it may exist on another computer: the characters Windows
 * allows, `$` endings included (a hidden share is still reachable by path).
 */
export function isValidRemoteShareName(name: string): boolean {
  return SHARE_NAME_RE.test(name) && name.trim().length > 0;
}

/**
 * The description file left in a shared folder, or null unless every field is
 * sound and consistent (an edited or foreign file is simply not recognised).
 */
export function parseShareDescriptor(raw: unknown): WinShareDescriptor | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const text = (key: string): string | null => (typeof d[key] === 'string' ? (d[key] as string) : null);
  if (d.schema !== SHARE_DESCRIPTOR_SCHEMA) return null;
  const shareName = text('shareName');
  const computerName = text('computerName');
  const address = text('address');
  const owner = text('owner');
  const createdAt = text('createdAt');
  const updatedAt = text('updatedAt');
  if (!shareName || !computerName || !address || !owner || !createdAt || !updatedAt) return null;
  // Shown in the UI: `COMPUTER\account`, or an e-mail address for a Microsoft account.
  if (!isPlainLine(owner, 256)) return null;
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) return null;
  if (!isValidShareName(shareName) || !isValidHostName(computerName)) return null;
  if (address.toLowerCase() !== shareAddress(computerName, shareName).toLowerCase()) return null;
  // The user list was added later: a file without it, or with an odd entry,
  // still describes its share — only sound names are taken over.
  const users = Array.isArray(d.users)
    ? (d.users as unknown[]).filter(
        (name): name is string => typeof name === 'string' && isValidMentionName(name)
      )
    : [];
  return { schema: SHARE_DESCRIPTOR_SCHEMA, shareName, computerName, address, owner, users, createdAt, updatedAt };
}

/**
 * What a user may type for a network location: `\\PC\Docs`, `\\PC`, `PC\Docs`,
 * `PC`, `192.168.1.20\Docs`. `share` is null when only a computer was given;
 * null altogether when it is not a computer path.
 */
export function parseNetworkAddress(value: string): { host: string; share: string | null } | null {
  const parts = value.trim().replace(/^[\\/]+/, '').split(/[\\/]/).filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return null;
  const host = parts[0] ?? '';
  const share = parts[1];
  if (!isValidHostName(host)) return null;
  if (share === undefined) return { host, share: null };
  if (!isValidRemoteShareName(share)) return null;
  return { host, share };
}

function pathSegments(p: string): string[] {
  const segments = p.split(/[\\/]+/).filter(Boolean);
  return /^[\\/]{2}/.test(p) ? ['\\\\', ...segments] : segments;
}

/**
 * True when `child` is `parent` or lies inside it, comparing whole segments
 * case-insensitively (Windows). A path that climbs with `..` is inside
 * nothing here: `Team\..\Secret` only looks as if it were inside `Team`, and
 * the comparison does not resolve it.
 */
export function isSameOrInsidePath(parent: string, child: string): boolean {
  const a = pathSegments(parent);
  const b = pathSegments(child);
  if (a.length === 0 || a.length > b.length || a.includes('..') || b.includes('..')) return false;
  return a.every((segment, i) => segment.toLowerCase() === b[i].toLowerCase());
}

/** `child` relative to `parent` with `\` separators; null when it is outside or the same path. */
export function relativeInsidePath(parent: string, child: string): string | null {
  if (!isSameOrInsidePath(parent, child)) return null;
  const b = pathSegments(child).slice(pathSegments(parent).length);
  return b.length === 0 ? null : b.join('\\');
}
