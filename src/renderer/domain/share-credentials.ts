import { isValidAccountName } from '../../shared/win-share-rules';

/**
 * Sign-in helpers for the access users of a Windows share (docs/22): generated
 * user names and passwords, the text an admin copies to hand them out, and
 * the passwords of the current app run. Nothing here is ever written to disk.
 */

/**
 * Short, plain words: two of them plus two digits make a name that reads
 * well. Exported so a test can take every such name and reach the fallback.
 */
export const NAME_WORDS = [
  'amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor',
  'ivory', 'jade', 'kite', 'lunar', 'maple', 'nova', 'oak', 'pine',
  'quartz', 'river', 'sage', 'topaz', 'umbra', 'violet', 'willow', 'zephyr',
] as const;
const NAME_DIGITS = '23456789';

/** Letters and digits without the look-alikes 0/o and 1/l, so the password can be typed from a message. */
const PASSWORD_LOWER = 'abcdefghijkmnpqrstuvwxyz';
const PASSWORD_UPPER = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const PASSWORD_DIGITS = '23456789';
const PASSWORD_ALL = `${PASSWORD_LOWER}${PASSWORD_UPPER}${PASSWORD_DIGITS}`;

export const SHARE_PASSWORD_LENGTH = 12;

/** Uniform integer in [0, maxExclusive): rejection sampling keeps the modulo step unbiased. */
function randomInt(maxExclusive: number): number {
  const limit = Math.floor(256 / maxExclusive) * maxExclusive;
  const buf = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % maxExclusive;
  }
}

function pick(alphabet: string): string {
  return alphabet[randomInt(alphabet.length)];
}

function pickWord(): string {
  return NAME_WORDS[randomInt(NAME_WORDS.length)];
}

function spell(alphabet: string, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += pick(alphabet);
  return out;
}

/**
 * A user name Windows accepts, `calm-falcon-48` for instance: lower case, so
 * it is typed the same way everywhere. Names in `taken` are skipped whatever
 * their case; if that keeps failing, a longer random tail closes the name
 * instead — and is checked the same way, so no candidate skips either test.
 * Throws only when even those names are all taken, which the word list makes
 * a practical impossibility.
 */
export function generateShareUserName(taken: Iterable<string> = []): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  const free = (name: string): boolean => !used.has(name) && isValidAccountName(name);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const name = `${pickWord()}-${pickWord()}-${spell(NAME_DIGITS, 2)}`;
    if (free(name)) return name;
  }
  // 24 × 23⁴ × 64 such names: a collision among a hundred draws is not to be
  // expected, and a taken one is skipped like any other.
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const name = `${pickWord()}-${spell(PASSWORD_LOWER, 4)}-${spell(NAME_DIGITS, 2)}`;
    if (free(name)) return name;
  }
  throw new Error('Every generated user name is already taken');
}

/**
 * Twelve characters with at least one lower-case letter, one capital and one
 * digit, which satisfies every password policy a stand-alone Windows asks for.
 */
export function generateSharePassword(): string {
  const chars = [pick(PASSWORD_LOWER), pick(PASSWORD_UPPER), pick(PASSWORD_DIGITS)];
  chars.push(...spell(PASSWORD_ALL, SHARE_PASSWORD_LENGTH - chars.length));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** The message an admin pastes to a user; lines without data are left out. */
export function formatShareCredentials(input: {
  heading: string;
  addressLabel: string;
  userLabel: string;
  passwordLabel: string;
  address: string | null;
  name: string;
  password: string | null;
}): string {
  const lines = [input.heading];
  if (input.address !== null) lines.push(`${input.addressLabel}: ${input.address}`);
  lines.push(`${input.userLabel}: ${input.name}`);
  if (input.password !== null) lines.push(`${input.passwordLabel}: ${input.password}`);
  return lines.join('\n');
}

/** Passwords set during this app run, by lower-cased account name; memory only. */
const knownPasswords = new Map<string, string>();

export function rememberSharePassword(name: string, password: string): void {
  knownPasswords.set(name.trim().toLowerCase(), password);
}

export function knownSharePassword(name: string): string | null {
  return knownPasswords.get(name.trim().toLowerCase()) ?? null;
}

export function forgetSharePassword(name: string): void {
  knownPasswords.delete(name.trim().toLowerCase());
}

export function clearSharePasswords(): void {
  knownPasswords.clear();
}
