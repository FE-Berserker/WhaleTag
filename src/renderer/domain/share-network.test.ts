import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { ShareLocationRole } from '../../shared/win-share-types';
import {
  classifyConnectCode,
  connectRequestFor,
  fileInSharedFolder,
  hostLabel,
  shareAddressText,
  sortHosts,
} from './share-network';

const credentials = { userName: ' alice ', password: 'pw', remember: true };

describe('shareAddressText', () => {
  it('spells a share the way Explorer does, and the computer alone when no share is chosen', () => {
    assert.equal(shareAddressText('OFFICE', 'Docs'), '\\\\OFFICE\\Docs');
    assert.equal(shareAddressText('192.168.1.20', null), '\\\\192.168.1.20');
  });
});

describe('hostLabel', () => {
  it('names a computer by name and address, or by address alone', () => {
    assert.equal(hostLabel({ address: '192.168.1.20', name: 'OFFICE' }), 'OFFICE (192.168.1.20)');
    assert.equal(hostLabel({ address: '192.168.1.21', name: null }), '192.168.1.21');
  });
});

describe('sortHosts', () => {
  it('puts named computers first, each group alphabetically', () => {
    const sorted = sortHosts([
      { address: '192.168.1.30', name: null },
      { address: '192.168.1.10', name: 'zeta' },
      { address: '192.168.1.20', name: null },
      { address: '192.168.1.5', name: 'Alpha' },
    ]);
    assert.deepEqual(
      sorted.map((h) => h.name ?? h.address),
      ['Alpha', 'zeta', '192.168.1.20', '192.168.1.30']
    );
  });
});

describe('classifyConnectCode', () => {
  it('maps the Windows error codes the dialogs explain', () => {
    assert.equal(classifyConnectCode(1326), 'Credentials');
    assert.equal(classifyConnectCode(1219), 'SessionConflict');
    assert.equal(classifyConnectCode(5), 'Denied');
    assert.equal(classifyConnectCode(53), 'NotFound');
    assert.equal(classifyConnectCode(67), 'NotFound');
    assert.equal(classifyConnectCode(1231), 'Unreachable');
    assert.equal(classifyConnectCode(1232), 'Unreachable');
    for (const code of [86, 1330, 1331, 1385, 1907]) {
      assert.equal(classifyConnectCode(code), 'Account');
    }
    assert.equal(classifyConnectCode(-1), 'Unknown');
    assert.equal(classifyConnectCode(9999), 'Unknown');
  });
});

describe('connectRequestFor', () => {
  it('builds the request for a typed share address', () => {
    assert.deepEqual(connectRequestFor('\\\\OFFICE\\Docs', credentials), {
      host: 'OFFICE',
      share: 'Docs',
      userName: 'alice',
      password: 'pw',
      remember: true,
      force: false,
    });
    assert.equal(connectRequestFor('OFFICE/Docs', credentials, true)?.force, true);
  });

  it('refuses an address without a share or with a bad share name', () => {
    assert.equal(connectRequestFor('\\\\OFFICE', credentials), null);
    assert.equal(connectRequestFor('C:\\Users', credentials), null);
    assert.equal(connectRequestFor('\\\\OFFICE\\a:b', credentials), null);
  });
});

describe('fileInSharedFolder', () => {
  const folder = 'C:\\Users\\me\\Team\\Docs';
  const admin = { kind: 'admin', folderPath: folder } as const;
  const member: ShareLocationRole = {
    kind: 'member',
    descriptor: {
      schema: 'whaletag-share/1',
      shareName: 'Docs',
      computerName: 'OFFICE',
      address: '\\\\OFFICE\\Docs',
      owner: 'alice',
      users: ['alice', 'bob'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  };

  it('takes every file of somebody else\'s share, the location being the share', () => {
    assert.equal(fileInSharedFolder(member, '\\\\OFFICE\\Docs', '\\\\OFFICE\\Docs\\a.txt'), true);
  });

  it('keeps the files under the shared folder of this computer and drops the rest', () => {
    assert.equal(fileInSharedFolder(admin, 'C:\\Users\\me\\Team', `${folder}\\a.txt`), true);
    assert.equal(fileInSharedFolder(admin, 'C:\\Users\\me\\Team', `${folder}\\deep\\b.txt`), true);
    assert.equal(
      fileInSharedFolder(admin, 'C:\\Users\\me\\Team', 'c:\\users\\me\\team\\docs\\a.txt'),
      true
    );
    assert.equal(fileInSharedFolder(admin, 'C:\\Users\\me\\Team', 'C:\\Users\\me\\Team\\a.txt'), false);
    assert.equal(
      fileInSharedFolder(admin, 'C:\\Users\\me\\Team', 'C:\\Users\\me\\Team\\Docs-old\\a.txt'),
      false
    );
  });

  it('takes every file when the location is the shared folder itself', () => {
    assert.equal(fileInSharedFolder(admin, folder, `${folder}\\a.txt`), true);
  });

  it('leaves the question open when the shared folder is not recognizably inside the location', () => {
    assert.equal(fileInSharedFolder(admin, 'Z:\\', 'Z:\\a.txt'), true);
    assert.equal(fileInSharedFolder(admin, 'D:\\', 'D:\\a.txt'), true);
    // Once the location is seen to hold the folder, the file has to be under it.
    assert.equal(fileInSharedFolder(admin, 'C:\\Users\\me', 'D:\\a.txt'), false);
  });
});
