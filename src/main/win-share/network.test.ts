import Module from 'node:module';
import type os from 'node:os';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isValidHostName } from '../../shared/win-share-rules';
import type { PowerShellRunOptions, PowerShellRunResult } from './run';

/**
 * The network side of sharing with the PowerShell runner stubbed: which
 * addresses a scan covers, that an untrusted host name or credential payload
 * never reaches Windows, and how Windows answers are translated. The real
 * scripts are exercised read-only by scripts.test.ts.
 */

const skip = process.platform !== 'win32' ? { skip: 'Windows only' } : {};

type RunCall = PowerShellRunOptions & { script: string };
let runCalls: RunCall[] = [];
let runImpl: (call: RunCall) => Promise<PowerShellRunResult>;

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === './run') {
    return {
      runPowerShellScript: (opts: PowerShellRunOptions) => {
        const call = { ...opts, script: opts.script } as RunCall;
        runCalls.push(call);
        return runImpl(call);
      },
    };
  }
  return originalLoad.apply(Module, [request, ...rest]);
};

type NetworkModule = typeof import('./network');
type ScriptsModule = typeof import('./scripts');
let mod: NetworkModule;
let scripts: ScriptsModule;

const answer = (result: unknown): PowerShellRunResult => ({
  result: result as Record<string, unknown> | null,
  stdout: '',
  stderr: '',
  exitCode: 0,
  cancelled: false,
  timedOut: false,
});

before(async () => {
  scripts = await import('./scripts');
  mod = await import('./network');
});

after(() => {
  (Module as any)._load = originalLoad;
});

beforeEach(() => {
  runCalls = [];
  runImpl = async () => answer(null);
});

const iface = (
  address: string,
  netmask: string,
  extra: Record<string, unknown> = {}
): os.NetworkInterfaceInfo =>
  ({
    address,
    netmask,
    family: 'IPv4',
    internal: false,
    mac: '00:00:00:00:00:00',
    cidr: '',
    ...extra,
  }) as os.NetworkInterfaceInfo;

describe('candidateAddresses', () => {
  it('lists the hosts of a /24 between its network and broadcast address', () => {
    const out = mod.candidateAddresses({ eth0: [iface('192.168.1.20', '255.255.255.0')] });
    assert.equal(out.length, 254);
    assert.equal(out[0], '192.168.1.1');
    assert.equal(out[out.length - 1], '192.168.1.254');
    assert.equal(out.includes('192.168.1.20'), true, 'this computer is in its own list');
    assert.equal(out.includes('192.168.1.0'), false);
    assert.equal(out.includes('192.168.1.255'), false);
  });

  it('reduces a large network to the /24 around this computer', () => {
    const out = mod.candidateAddresses({ eth0: [iface('10.20.30.7', '255.0.0.0')] });
    assert.equal(out.length, 1022);
    assert.equal(out[0], '10.20.28.1');
    assert.equal(out[out.length - 1], '10.20.31.254');
  });

  it('widens a small network to at least a /24 so neighbours are not cut off', () => {
    const out = mod.candidateAddresses({ eth0: [iface('192.168.1.9', '255.255.255.240')] });
    assert.equal(out.length, 254);
    assert.equal(out.includes('192.168.1.200'), true);
  });

  it('skips loopback, IPv6, link-local and lease-less interfaces', () => {
    const out = mod.candidateAddresses({
      lo: [iface('127.0.0.1', '255.0.0.0', { internal: true })],
      v6: [iface('fe80::1', 'ffff:ffff:ffff:ffff::', { family: 'IPv6' })],
      apipa: [iface('169.254.3.4', '255.255.0.0')],
      noLease: [iface('192.168.5.5', '0.0.0.0')],
      pointToPoint: [iface('192.168.9.9', '255.255.255.255')],
    });
    assert.deepEqual(out, []);
  });

  it('does not probe the public hosts around a public address of this computer', () => {
    const out = mod.candidateAddresses({
      server: [iface('203.0.113.5', '255.255.252.0')],
      lan: [iface('192.168.1.20', '255.255.255.0')],
    });
    assert.equal(out.length, 254);
    assert.equal(out.every((address) => address.startsWith('192.168.1.')), true);
  });

  it('lists each address once across overlapping interfaces', () => {
    const out = mod.candidateAddresses({
      lan: [iface('192.168.1.20', '255.255.255.0')],
      wlan: [iface('192.168.1.21', '255.255.255.128')],
    });
    assert.equal(out.length, 254);
    assert.equal(new Set(out).size, out.length);
  });

  it('answers for this machine without throwing', () => {
    const out = mod.candidateAddresses();
    for (const address of out) assert.match(address, /^\d{1,3}(\.\d{1,3}){3}$/);
  });
});

describe('listRemoteShares', () => {
  it('refuses anything but a computer name before any PowerShell runs', async () => {
    for (const bad of [undefined, null, 42, '', 'a b', 'host;x', 'x'.repeat(70), '\\\\PC', 'PC\\Docs']) {
      await assert.rejects(() => mod.listRemoteShares(bad), /Invalid computer name/);
    }
    assert.equal(runCalls.length, 0);
  });

  it('passes only the host to the share-list script', async () => {
    runImpl = async () => answer({ ok: true, shares: [] });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), { ok: true, shares: [] });
    assert.equal(runCalls.length, 1);
    assert.equal(runCalls[0].script, scripts.LIST_SHARES_SCRIPT);
    assert.deepEqual(runCalls[0].input, { host: 'OFFICE' });
  });

  it('keeps the well-formed disk shares and drops the rest', async () => {
    runImpl = async () =>
      answer({
        ok: true,
        shares: [
          { name: 'Docs', comment: 'Team documents' },
          { name: 'Photos', comment: 5 },
          { name: '', comment: '' },
          { name: 'a:b', comment: '' },
          { comment: 'no name' },
          null,
        ],
      });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), {
      ok: true,
      shares: [
        { name: 'Docs', comment: 'Team documents' },
        { name: 'Photos', comment: '' },
      ],
    });
  });

  it('translates the Windows error and says when credentials are wanted', async () => {
    runImpl = async () => answer({ ok: false, code: 1326, needsCredentials: true });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), { ok: false, code: 1326, needsCredentials: true });
    runImpl = async () => answer({ ok: false, code: 5, needsCredentials: false });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), { ok: false, code: 5, needsCredentials: true });
    runImpl = async () => answer({ ok: false, code: 53, needsCredentials: false });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), { ok: false, code: 53, needsCredentials: false });
  });

  it('reports a script that produced nothing as an unknown error', async () => {
    runImpl = async () => answer(null);
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), { ok: false, code: -1, needsCredentials: false });
    runImpl = async () => answer({ ok: false });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), { ok: false, code: -1, needsCredentials: false });
  });

  it('keeps the PowerShell diagnostic behind an unknown error', async () => {
    runImpl = async () => answer({ ok: false, code: -1, message: 'Add-Type failed' });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), {
      ok: false,
      code: -1,
      needsCredentials: false,
      message: 'Add-Type failed',
    });
    runImpl = async () => ({ ...answer(null), stderr: 'script parser failed' });
    assert.deepEqual(await mod.listRemoteShares('OFFICE'), {
      ok: false,
      code: -1,
      needsCredentials: false,
      message: 'script parser failed',
    });
  });
});

describe('connectShare', () => {
  const valid = { host: 'OFFICE', share: 'Docs', userName: 'reader', password: 'pw' };

  it('refuses a malformed request before any PowerShell runs', async () => {
    const bad = [
      null,
      'x',
      {},
      { ...valid, host: 'bad host' },
      { ...valid, share: '' },
      { ...valid, share: 'a:b' },
      { ...valid, share: 'Docs\\..\\x' },
      { ...valid, userName: 'u', password: 5 },
      { ...valid, userName: undefined, password: '' },
      { ...valid, userName: 'a\nb', password: '' },
      { ...valid, userName: 'u'.repeat(105), password: '' },
      { ...valid, password: 'p'.repeat(257) },
    ];
    for (const req of bad) {
      await assert.rejects(
        () => mod.connectShare(req),
        /Invalid (connect request|computer name|share name|credentials)/
      );
    }
    assert.equal(runCalls.length, 0);
  });

  it('hands host, share and credentials to the connect script with force and remember off by default', async () => {
    runImpl = async () => answer({ ok: true, code: 0, retried: false, remembered: true, message: '' });
    assert.deepEqual(await mod.connectShare(valid), { ok: true, remembered: true });
    assert.equal(runCalls.length, 1);
    assert.equal(runCalls[0].script, scripts.CONNECT_SCRIPT);
    assert.equal(runCalls[0].timeoutMs, 45_000);
    assert.deepEqual(runCalls[0].input, {
      host: 'OFFICE',
      share: 'Docs',
      userName: 'reader',
      password: 'pw',
      force: false,
      remember: false,
    });
  });

  it('passes force and remember only as real booleans', async () => {
    runImpl = async () => answer({ ok: true, remembered: false });
    await mod.connectShare({ ...valid, remember: 'yes', force: 1 });
    assert.deepEqual(
      { force: runCalls[0].input.force, remember: runCalls[0].input.remember },
      { force: false, remember: false }
    );
    await mod.connectShare({ ...valid, remember: true, force: true }, async () => true);
    assert.deepEqual(
      { force: runCalls[1].input.force, remember: runCalls[1].input.remember },
      { force: true, remember: true }
    );
    // Windows not storing the credential is reported, not mistaken for success with memory.
    assert.deepEqual(await mod.connectShare({ ...valid, remember: true }), { ok: true, remembered: false });
  });

  it('asks before a forced connect, and a decline runs nothing', async () => {
    runImpl = async () => answer({ ok: true, remembered: false });
    const asked: unknown[] = [];
    const declined = await mod.connectShare({ ...valid, force: true }, async (req) => {
      asked.push(req);
      return false;
    });
    assert.deepEqual(declined, { ok: false, code: 1219, cancelled: true });
    assert.deepEqual(asked, [
      { host: 'OFFICE', share: 'Docs', userName: 'reader', password: 'pw', force: true, remember: false },
    ]);
    assert.equal(runCalls.length, 0, 'the connect script never ran');
    // Without anybody to ask, a forced connect is not confirmed either.
    assert.deepEqual(await mod.connectShare({ ...valid, force: true }), {
      ok: false,
      code: 1219,
      cancelled: true,
    });
    assert.equal(runCalls.length, 0);
  });

  it('does not ask for a connect that is not forced', async () => {
    runImpl = async () => answer({ ok: true, remembered: false });
    const asked: unknown[] = [];
    await mod.connectShare(valid, async (req) => {
      asked.push(req);
      return false;
    });
    assert.equal(runCalls.length, 1, 'the script ran without a confirmation');
    assert.deepEqual(asked, []);
  });

  it('reports a refused connection with its Windows code', async () => {
    runImpl = async () => answer({ ok: false, code: 1326, retried: false, remembered: false, message: '' });
    assert.deepEqual(await mod.connectShare(valid), { ok: false, code: 1326 });
    runImpl = async () => answer({ ok: false, code: 1219, retried: true });
    assert.deepEqual(await mod.connectShare(valid), { ok: false, code: 1219 });
    runImpl = async () => answer({ ok: false, code: -1, message: 'Add-Type failed' });
    assert.deepEqual(await mod.connectShare(valid), {
      ok: false,
      code: -1,
      message: 'Add-Type failed',
    });
    runImpl = async () => answer(null);
    assert.deepEqual(await mod.connectShare(valid), { ok: false, code: -1 });
  });
});

describe('isSmbReachable and discoverSmbHosts', () => {
  it('is false for a computer that never answers', async () => {
    // 192.0.2.0/24 is reserved for documentation and never routes anywhere.
    assert.equal(await mod.isSmbReachable('192.0.2.254'), false);
    assert.equal(await mod.isSmbReachable('no-such-host.invalid'), false);
  });

  it('discovers only well-formed IPv4 hosts with a name or none', skip, async () => {
    const hosts = await mod.discoverSmbHosts();
    assert.ok(Array.isArray(hosts));
    for (const host of hosts) {
      assert.match(host.address, /^\d{1,3}(\.\d{1,3}){3}$/);
      if (host.name !== null) assert.equal(isValidHostName(host.name), true, host.name);
    }
    assert.equal(new Set(hosts.map((h) => h.address)).size, hosts.length, 'no duplicates');
  });
});
