import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ACCOUNT_NAME_MAX_LENGTH,
  SHARE_DESCRIPTOR_SCHEMA,
  SHARE_NAME_MAX_LENGTH,
  isSameOrInsidePath,
  isValidAccountName,
  isValidHostName,
  isValidRemoteShareName,
  isValidShareName,
  parseNetworkAddress,
  parseShareDescriptor,
  relativeInsidePath,
  shareAddress,
  suggestShareName,
} from './win-share-rules';

describe('isValidShareName', () => {
  it('accepts ordinary names and the 80-character limit', () => {
    assert.equal(isValidShareName('Docs'), true);
    assert.equal(isValidShareName('My Pics 2026'), true);
    assert.equal(isValidShareName('a'.repeat(SHARE_NAME_MAX_LENGTH)), true);
    assert.equal(isValidShareName('a'.repeat(SHARE_NAME_MAX_LENGTH + 1)), false);
  });

  it('rejects every character Windows forbids in a share name', () => {
    for (const ch of ['\\', '/', ']', '[', ':', '|', '<', '>', '+', '=', ';', ',', '*', '?', '"']) {
      assert.equal(isValidShareName(`a${ch}b`), false, `must reject ${ch}`);
    }
  });

  it('rejects empty names, hidden ($) names and the administrative shares', () => {
    assert.equal(isValidShareName(''), false);
    assert.equal(isValidShareName('   '), false);
    assert.equal(isValidShareName('secret$'), false);
    for (const name of ['admin$', 'C$', 'ipc$', 'PRINT$']) {
      assert.equal(isValidShareName(name), false, `must reject ${name}`);
    }
  });
});

describe('isValidAccountName', () => {
  it('accepts ordinary account names and the 20-character limit', () => {
    assert.equal(isValidAccountName('reader'), true);
    assert.equal(isValidAccountName('share_user-01'), true);
    assert.equal(isValidAccountName('a'.repeat(ACCOUNT_NAME_MAX_LENGTH)), true);
    assert.equal(isValidAccountName('a'.repeat(ACCOUNT_NAME_MAX_LENGTH + 1)), false);
  });

  it('rejects every character Windows forbids in an account name', () => {
    for (const ch of ['"', '/', '\\', '[', ']', ':', ';', '|', '=', ',', '+', '*', '?', '<', '>']) {
      assert.equal(isValidAccountName(`a${ch}b`), false, `must reject ${ch}`);
    }
  });

  it('rejects empty names, a trailing dot and the reserved device names', () => {
    assert.equal(isValidAccountName(''), false);
    assert.equal(isValidAccountName('reader.'), false);
    for (const name of ['CON', 'prn', 'Aux', 'NUL', 'com1', 'LPT9']) {
      assert.equal(isValidAccountName(name), false, `must reject ${name}`);
    }
    // case-sensitive reserved lists would be a classic bug: "con" vs "Con"
    assert.equal(isValidAccountName('console'), true);
  });
});

describe('suggestShareName', () => {
  it('uses the last path segment', () => {
    assert.equal(suggestShareName('C:\\Users\\me\\Docs'), 'Docs');
    assert.equal(suggestShareName('/home/me/photos'), 'photos');
    assert.equal(suggestShareName('C:\\'), 'C_');
  });

  it('replaces forbidden characters and trims a hidden or dangling tail', () => {
    assert.equal(suggestShareName('D:\\my pics<2026>'), 'my pics_2026_');
    assert.equal(suggestShareName('D:\\secret$'), 'secret');
    assert.equal(suggestShareName('C:\\ spaced. '), 'spaced');
  });

  it('falls back to a generic name when nothing usable is left', () => {
    assert.equal(suggestShareName(''), 'Share');
    assert.equal(suggestShareName('\\\\server\\share\\'), 'share');
    assert.equal(suggestShareName('\\\\server\\'), 'server');
    assert.equal(suggestShareName('$'), 'Share');
    assert.ok(suggestShareName('x'.repeat(200)).length <= SHARE_NAME_MAX_LENGTH);
  });
});

describe('shareAddress and host names', () => {
  it('formats the address a user types', () => {
    assert.equal(shareAddress('OFFICE', 'Docs'), '\\\\OFFICE\\Docs');
    assert.equal(shareAddress('192.168.1.20', 'Photos 2026'), '\\\\192.168.1.20\\Photos 2026');
  });

  it('accepts computer names and IPv4 addresses, nothing with a space, slash or odd length', () => {
    for (const good of ['PC', 'DESKTOP-ABC123', 'my_pc', 'file.server.local', '192.168.1.20', 'a.b']) {
      assert.equal(isValidHostName(good), true, good);
    }
    for (const bad of ['', ' pc', 'pc docs', 'pc\\Docs', '\\\\PC', 'pc;rm', '-pc', '.pc', 'x'.repeat(64)]) {
      assert.equal(isValidHostName(bad), false, bad);
    }
  });

  it('accepts remote share names Windows allows, hidden ones included', () => {
    for (const good of ['Docs', 'Photos 2026', 'backup$', 'deepsharename']) {
      assert.equal(isValidRemoteShareName(good), true, good);
    }
    for (const bad of ['', '  ', 'a:b', 'a\\b', 'a'.repeat(81), 'x?y']) {
      assert.equal(isValidRemoteShareName(bad), false, bad);
    }
  });
});

describe('parseNetworkAddress', () => {
  it('reads a computer with or without a share, whatever prefix is typed', () => {
    assert.deepEqual(parseNetworkAddress('\\\\OFFICE\\Docs'), { host: 'OFFICE', share: 'Docs' });
    assert.deepEqual(parseNetworkAddress('\\\\192.168.1.20\\Photos'), { host: '192.168.1.20', share: 'Photos' });
    assert.deepEqual(parseNetworkAddress('  OFFICE\\Docs  '), { host: 'OFFICE', share: 'Docs' });
    assert.deepEqual(parseNetworkAddress('OFFICE'), { host: 'OFFICE', share: null });
    assert.deepEqual(parseNetworkAddress('\\\\OFFICE'), { host: 'OFFICE', share: null });
    assert.deepEqual(parseNetworkAddress('//OFFICE'), { host: 'OFFICE', share: null });
    assert.deepEqual(parseNetworkAddress('OFFICE\\'), { host: 'OFFICE', share: null });
    assert.deepEqual(parseNetworkAddress('192.168.1.20'), { host: '192.168.1.20', share: null });
  });

  it('refuses what is not a computer path', () => {
    for (const bad of ['', '   ', 'C:\\Users', '\\\\PC\\Docs\\sub', 'PC\\a:b', 'my pc']) {
      assert.equal(parseNetworkAddress(bad), null, bad);
    }
  });
});

describe('parseShareDescriptor', () => {
  const good = {
    schema: SHARE_DESCRIPTOR_SCHEMA,
    shareName: 'Docs',
    computerName: 'OFFICE',
    address: '\\\\OFFICE\\Docs',
    owner: 'kim',
    users: ['bob'],
    createdAt: '2026-12-18T01:00:00.000Z',
    updatedAt: '2026-12-18T02:00:00.000Z',
  };

  it('accepts a sound description and returns it trimmed to its fields', () => {
    assert.deepEqual(parseShareDescriptor({ ...good, extra: 'ignored' }), good);
    // The address only has to agree with the computer and share names.
    assert.deepEqual(parseShareDescriptor({ ...good, address: '\\\\office\\docs' }), {
      ...good,
      address: '\\\\office\\docs',
    });
  });

  it('refuses a foreign, incomplete or inconsistent file', () => {
    const bad: unknown[] = [
      null,
      'text',
      [],
      {},
      { ...good, schema: 'whaletag-share/2' },
      { ...good, owner: undefined },
      { ...good, shareName: 5 },
      { ...good, shareName: 'Docs$' },
      { ...good, computerName: 'bad host' },
      { ...good, address: '\\\\OTHER\\Docs' },
      { ...good, address: '\\\\OFFICE\\Other' },
      { ...good, createdAt: 'yesterday' },
      { ...good, updatedAt: 1766000000000 },
    ];
    for (const item of bad) assert.equal(parseShareDescriptor(item), null, JSON.stringify(item));
  });

  it('takes over only sound access-user names, none for an older file', () => {
    assert.deepEqual(parseShareDescriptor({ ...good, users: undefined })?.users, []);
    assert.deepEqual(parseShareDescriptor({ ...good, users: 'bob' })?.users, []);
    assert.deepEqual(parseShareDescriptor({ ...good, users: ['bob', 'kim', 7, '', 'a@b'] })?.users, [
      'bob',
      'kim',
    ]);
  });
});

describe('isSameOrInsidePath and relativeInsidePath', () => {
  it('compares whole path segments case-insensitively', () => {
    assert.equal(isSameOrInsidePath('C:\\Users\\kim', 'C:\\Users\\kim'), true);
    assert.equal(isSameOrInsidePath('C:\\Users\\kim', 'c:\\users\\KIM\\Documents'), true);
    assert.equal(isSameOrInsidePath('C:\\Users\\kim', 'C:\\Users\\kim2\\Documents'), false, 'kim2 is not inside kim');
    assert.equal(isSameOrInsidePath('C:\\Users\\kim\\Documents', 'C:\\Users\\kim'), false, 'not the other way round');
    assert.equal(isSameOrInsidePath('C:\\Users\\kim\\', 'C:\\Users\\kim\\Documents\\'), true);
    assert.equal(isSameOrInsidePath('', 'C:\\'), false);
  });

  it('does not confuse a UNC path with a local drive path', () => {
    assert.equal(isSameOrInsidePath('\\\\OFFICE\\Docs', '\\\\office\\docs\\study'), true);
    assert.equal(isSameOrInsidePath('OFFICE\\Docs', '\\\\OFFICE\\Docs'), false);
    assert.equal(isSameOrInsidePath('C:\\Docs', '\\\\C\\Docs'), false);
  });

  it('puts a path that climbs with `..` inside nothing', () => {
    // `Team\..\Secret` only looks as if it were inside `Team`.
    assert.equal(isSameOrInsidePath('C:\\Users\\kim', 'C:\\Users\\kim\\..\\Documents'), false);
    assert.equal(isSameOrInsidePath('C:\\Users\\kim\\..', 'C:\\Users'), false);
    assert.equal(relativeInsidePath('C:\\Users\\kim', 'C:\\Users\\kim\\..\\kim2'), null);
  });

  it('gives the relative path with backslashes, or null when outside or the same', () => {
    assert.equal(relativeInsidePath('C:\\Users\\kim', 'C:\\Users\\kim\\Documents\\study\\docs'), 'Documents\\study\\docs');
    assert.equal(relativeInsidePath('C:\\Users\\kim', 'C:\\Users\\kim'), null);
    assert.equal(relativeInsidePath('C:\\Users\\kim', 'C:\\Users\\kim2'), null);
    assert.equal(relativeInsidePath('\\\\OFFICE\\Docs', '\\\\OFFICE\\docs'), null);
  });
});
