import { Resolver } from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';

import { isValidHostName, isValidRemoteShareName } from '../../shared/win-share-rules';
import type {
  RemoteShare,
  RemoteShareList,
  ShareConnectRequest,
  ShareConnectResult,
  SmbHost,
} from '../../shared/win-share-types';
import { runPowerShellScript, type PowerShellRunResult } from './run';
import { CONNECT_SCRIPT, LIST_SHARES_SCRIPT } from './scripts';

/**
 * The other side of a share: finding the computers of the local network that
 * answer on the SMB port, listing the disk shares of one of them, and opening
 * a session to a share with an account and a password. Discovery is a plain
 * TCP connect to port 445 — the same port Windows itself uses — and never
 * guesses a password.
 */

const SMB_PORT = 445;
/** A computer that is on answers within a few milliseconds; one that is off never answers. */
const CONNECT_TIMEOUT_MS = 450;
const CONCURRENCY = 128;
/** How long an offline location is given before it counts as unreachable. */
const REACHABLE_TIMEOUT_MS = 2000;
const NAME_LOOKUP_TIMEOUT_MS = 1500;
/** Widest network scanned as a whole; larger ones are reduced to the /24 of this computer. */
const MIN_PREFIX = 22;
/** Windows error codes that say the credentials were refused. */
const CREDENTIAL_ERRORS = new Set([5, 86, 1326, 1330, 1331, 1385, 1907]);
/** Windows error 1219: this computer already connects to that computer as another account. */
const SESSION_CONFLICT_CODE = 1219;
const MAX_USER_NAME = 104;
const MAX_PASSWORD = 256;
const MAX_ERROR_DETAIL = 1000;

/** Keep the script's real failure instead of collapsing every internal error to code -1. */
function errorDetail(run: PowerShellRunResult): string | undefined {
  const scripted = typeof run.result?.message === 'string' ? run.result.message.trim() : '';
  const detail = scripted || run.stderr.trim();
  return detail ? detail.slice(0, MAX_ERROR_DETAIL) : undefined;
}

/** IPv4 computers of this machine's networks that have port 445 open, names when known. */
export async function discoverSmbHosts(): Promise<SmbHost[]> {
  const found = await filterOpen(candidateAddresses(), CONNECT_TIMEOUT_MS);
  const names = await reverseNames(found);
  const hosts = found.map((address, index) => ({ address, name: names[index] }));
  return hosts.sort((a, b) => (ipv4ToNumber(a.address) ?? 0) - (ipv4ToNumber(b.address) ?? 0));
}

/**
 * Whether the computer of a `\\computer\...` path answers on the SMB port.
 * Callers ask this before touching a network location, so that an offline
 * server costs a bounded wait here instead of a long block inside `fs`.
 */
export function isSmbReachable(computer: string): Promise<boolean> {
  return hasOpenPort(computer, REACHABLE_TIMEOUT_MS);
}

/** Every address of the local networks, as `os.networkInterfaces()` reports them. */
export function candidateAddresses(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string[] {
  const out: string[] = [];
  for (const list of Object.values(interfaces)) {
    for (const iface of list ?? []) {
      if (iface.internal || String(iface.family) !== 'IPv4') continue;
      const ip = ipv4ToNumber(iface.address);
      const mask = ipv4ToNumber(iface.netmask);
      if (ip === null || mask === null || !isContiguousMask(mask)) continue;
      // 169.254.x.x is what Windows assigns when DHCP failed: nobody is there.
      if (ip >>> 16 === 0xa9fe) continue;
      // A LAN is addressed privately. A public address on this computer (a
      // server, a VPN) is no reason to probe the public hosts around it;
      // their shares can still be opened by path.
      if (!isPrivateIpv4(ip)) continue;
      const width = Math.max(MIN_PREFIX, Math.min(bitCount(mask), 24));
      const hostBits = 32 - width;
      const base = (ip & (~0 << hostBits)) >>> 0;
      // Network and broadcast address are skipped.
      for (let host = 1; host < (1 << hostBits) - 1; host += 1) {
        out.push(numberToIpv4((base + host) >>> 0));
      }
    }
  }
  return [...new Set(out)];
}

/** 10/8, 172.16/12 and 192.168/16. */
function isPrivateIpv4(ip: number): boolean {
  return ip >>> 24 === 10 || ip >>> 20 === 0xac1 || ip >>> 16 === 0xc0a8;
}

/** Ones from the top, then zeros: a real netmask (0.0.0.0 — no lease — and /32 are not). */
function isContiguousMask(mask: number): boolean {
  if (mask === 0 || mask === 0xffffffff) return false;
  let rest = mask >>> 0;
  while ((rest & 0x80000000) !== 0) rest = (rest << 1) >>> 0;
  return rest === 0;
}

function bitCount(n: number): number {
  let count = 0;
  for (let rest = n >>> 0; rest !== 0; rest &= rest - 1) count += 1;
  return count;
}

function ipv4ToNumber(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function numberToIpv4(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function hasOpenPort(host: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const settle = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
    socket.connect({ host, port: SMB_PORT });
  });
}

function filterOpen(hosts: string[], timeoutMs: number): Promise<string[]> {
  return new Promise((resolve) => {
    const found: string[] = [];
    let next = 0;
    let active = 0;
    const settle = () => {
      if (active === 0 && next >= hosts.length) resolve(found);
    };
    const launch = () => {
      while (active < CONCURRENCY && next < hosts.length) {
        const host = hosts[next];
        next += 1;
        active += 1;
        void hasOpenPort(host, timeoutMs).then((open) => {
          if (open) found.push(host);
          active -= 1;
          launch();
          settle();
        });
      }
      settle();
    };
    launch();
  });
}

/** One resolver serves every lookup, and only this many run at once. */
const NAME_CONCURRENCY = 16;
const nameResolver = new Resolver({ timeout: NAME_LOOKUP_TIMEOUT_MS, tries: 1 });

/** The names of `addresses`, in their order (null for the ones without one). */
async function reverseNames(addresses: string[]): Promise<(string | null)[]> {
  const names: (string | null)[] = new Array(addresses.length).fill(null);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < addresses.length) {
      const index = next;
      next += 1;
      names[index] = await reverseName(addresses[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(NAME_CONCURRENCY, addresses.length) }, () => worker())
  );
  return names;
}

async function reverseName(address: string): Promise<string | null> {
  try {
    const [first] = await nameResolver.reverse(address);
    const name = (first ?? '').replace(/\.$/, '');
    return isValidHostName(name) ? name : null;
  } catch {
    return null;
  }
}

/** The disk shares of another computer; `needsCredentials` when Windows wants an account first. */
export async function listRemoteShares(rawHost: unknown): Promise<RemoteShareList> {
  const host = requireHostName(rawHost);
  const run = await runPowerShellScript({ script: LIST_SHARES_SCRIPT, input: { host } });
  const result = run.result;
  if (result?.ok === true) {
    const shares: RemoteShare[] = Array.isArray(result.shares)
      ? result.shares
          .filter(
            (s): s is RemoteShare =>
              !!s &&
              typeof s === 'object' &&
              typeof (s as { name?: unknown }).name === 'string' &&
              isValidRemoteShareName((s as { name: string }).name)
          )
          .map((s) => ({ name: s.name, comment: typeof s.comment === 'string' ? s.comment : '' }))
      : [];
    return { ok: true, shares };
  }
  const code = typeof result?.code === 'number' ? result.code : -1;
  const message = errorDetail(run);
  return {
    ok: false,
    code,
    needsCredentials: CREDENTIAL_ERRORS.has(code),
    ...(message ? { message } : {}),
  };
}

/**
 * Open a session to `\\host\share`; the credentials are handed to Windows
 * and not kept by WhaleTag. A forced connect (drop the sessions this
 * computer holds as another account, error 1219) needs `confirmForce` to
 * agree first — the renderer only asks; without it the answer is a
 * cancellation with the conflict code.
 */
export async function connectShare(
  raw: unknown,
  confirmForce: (req: ShareConnectRequest) => Promise<boolean> = async () => false
): Promise<ShareConnectResult> {
  const req = parseConnectRequest(raw);
  if (req.force && !(await confirmForce(req))) {
    return { ok: false, code: SESSION_CONFLICT_CODE, cancelled: true };
  }
  const run = await runPowerShellScript({
    script: CONNECT_SCRIPT,
    input: {
      host: req.host,
      share: req.share,
      userName: req.userName,
      password: req.password,
      force: req.force,
      remember: req.remember,
    },
    timeoutMs: 45_000,
  });
  const result = run.result;
  if (result?.ok === true) {
    const conflict =
      typeof result.credentialConflict === 'string' ? result.credentialConflict : '';
    return conflict
      ? { ok: true, remembered: false, credentialConflict: conflict }
      : { ok: true, remembered: result.remembered === true };
  }
  const code = typeof result?.code === 'number' ? result.code : -1;
  const message = errorDetail(run);
  return { ok: false, code, ...(message ? { message } : {}) };
}

function requireHostName(raw: unknown): string {
  if (typeof raw !== 'string' || !isValidHostName(raw)) {
    throw new Error('Invalid computer name');
  }
  return raw;
}

function parseConnectRequest(raw: unknown): ShareConnectRequest {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid connect request');
  const r = raw as Record<string, unknown>;
  if (typeof r.host !== 'string') throw new Error('Invalid connect request');
  requireHostName(r.host);
  if (typeof r.share !== 'string' || !isValidRemoteShareName(r.share)) {
    throw new Error('Invalid share name');
  }
  if (typeof r.userName !== 'string' || typeof r.password !== 'string') {
    throw new Error('Invalid credentials');
  }
  if (
    r.userName.length > MAX_USER_NAME ||
    r.password.length > MAX_PASSWORD ||
    // eslint-disable-next-line no-control-regex -- a control character in an account name is never meant for Windows
    /[\u0000-\u001f]/.test(r.userName)
  ) {
    throw new Error('Invalid credentials');
  }
  return {
    host: r.host,
    share: r.share,
    userName: r.userName,
    password: r.password,
    force: r.force === true,
    remember: r.remember === true,
  };
}
