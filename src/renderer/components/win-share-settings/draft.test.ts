import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { WinShareConfig, WinShareStatus } from '../../../shared/win-share-types';
import {
  addingProblem,
  buildApplyRequest,
  draftFromConfig,
  folderKey,
  isDirty,
  isPoolChanged,
  sameShares,
  sameUsers,
  shareProblems,
  sharesOfUser,
  userProblems,
  type Draft,
  type DraftShare,
  type DraftUser,
} from './draft';

const HOME = 'C:\\Users\\me\\Docs';

function config(overrides: Partial<WinShareConfig> = {}): WinShareConfig {
  return {
    users: [{ name: 'alice' }],
    shares: [
      { folderPath: HOME, shareName: 'Docs', users: [{ name: 'alice', permission: 'read' }] },
    ],
    ...overrides,
  };
}

function status(overrides: Partial<WinShareStatus> = {}): WinShareStatus {
  return {
    platform: 'win32',
    supported: true,
    computerName: 'PC',
    config: config(),
    actual: [{ path: HOME, access: [{ account: 'Everyone', right: 'Read' }] }],
    accounts: [{ name: 'alice', exists: true, enabled: true, managed: true }],
    error: null,
    ...overrides,
  };
}

function share(overrides: Partial<DraftShare> = {}): DraftShare {
  return { key: 1, folderPath: HOME, shareName: 'Docs', ...overrides };
}

function user(overrides: Partial<DraftUser> = {}): DraftUser {
  return { key: 2, name: 'alice', persisted: true, ...overrides };
}

function draft(overrides: Partial<Draft> = {}): Draft {
  return { shares: [share()], users: [user()], ...overrides };
}

describe('win-share-settings/draftFromConfig', () => {
  it('gives every row its own key, across drafts, and carries no password', () => {
    const first = draftFromConfig(status().config);
    const second = draftFromConfig(status().config);
    assert.deepEqual(first.shares, [{ key: first.shares[0].key, folderPath: HOME, shareName: 'Docs' }]);
    assert.deepEqual(first.users, [{ key: first.users[0].key, name: 'alice', persisted: true }]);
    assert.ok(first.shares[0].key !== first.users[0].key, 'a share and a user do not share a key');
    assert.ok(second.shares[0].key > first.users[0].key, 'a later draft never reuses a key');
  });
});

describe('win-share-settings/folderKey', () => {
  it('compares a folder as Windows does: case, slashes and a trailing separator do not matter', () => {
    assert.equal(folderKey('C:\\Users\\Me\\Docs\\'), 'c:\\users\\me\\docs');
    assert.equal(folderKey('c:/users/me/docs'), 'c:\\users\\me\\docs');
    assert.equal(folderKey('  C:\\USERS\\ME\\DOCS  '), 'c:\\users\\me\\docs');
    assert.equal(folderKey('C:\\Users\\me\\Docs2'), 'c:\\users\\me\\docs2');
  });
});

describe('win-share-settings/sameShares + sameUsers', () => {
  it('reads a share name or folder as the same when only whitespace differs', () => {
    assert.ok(sameShares([share({ shareName: ' Docs ' })], config().shares));
    assert.ok(!sameShares([share({ shareName: 'Docs2' })], config().shares));
    assert.ok(!sameShares([share(), share({ key: 3 })], config().shares));
  });

  it('takes the lists in their order', () => {
    const two = config({ users: [{ name: 'alice' }, { name: 'bob' }] });
    assert.ok(sameUsers([{ key: 1, name: 'alice', persisted: true }, { key: 2, name: 'bob', persisted: true }], two.users));
    assert.ok(!sameUsers([{ key: 1, name: 'bob', persisted: true }, { key: 2, name: 'alice', persisted: true }], two.users));
  });
});

describe('win-share-settings/shareProblems', () => {
  it('names what is wrong with each row, and leaves a sound row null', () => {
    assert.deepEqual(
      shareProblems([
        share({ key: 1, folderPath: '  ', shareName: 'Empty' }),
        share({ key: 2, shareName: 'bad:name' }),
        share({ key: 3, shareName: 'Docs' }),
        share({ key: 4, folderPath: 'c:/users/me/docs/', shareName: 'Again' }),
        share({ key: 5, folderPath: 'C:\\Media', shareName: 'docs' }),
        share({ key: 6, folderPath: 'C:\\Media', shareName: 'Media' }),
      ]),
      ['FolderRequired', 'NameInvalid', null, 'FolderTwice', 'NameTwice', null]
    );
  });
});

describe('win-share-settings/userProblems + addingProblem', () => {
  it('names what is wrong with each user, and what is wrong about adding one', () => {
    assert.deepEqual(
      userProblems([user({ key: 1, name: 'bad name' }), user({ key: 2, name: 'alice' }), user({ key: 3, name: 'ALICE' })]),
      ['Invalid', null, 'Duplicate']
    );
    const rows = [user()];
    assert.equal(addingProblem(rows, ''), null, 'nothing is typed yet');
    assert.equal(addingProblem(rows, 'bad name'), 'Invalid');
    assert.equal(addingProblem(rows, 'Alice'), 'Duplicate');
    assert.equal(addingProblem(rows, 'bob'), null);
  });
});

describe('win-share-settings/isPoolChanged + isDirty', () => {
  it('sends the users along only when the list changed or a password was typed', () => {
    assert.ok(!isPoolChanged(draft(), config()));
    assert.ok(isPoolChanged(draft({ users: [user(), user({ key: 3, name: 'bob' })] }), config()));
    assert.ok(isPoolChanged(draft({ users: [] }), config()));
    assert.ok(isPoolChanged(draft({ users: [user({ password: 'new' })] }), config()));
  });

  it('is dirty for an edited share, a changed user list, or a share Windows lost', () => {
    assert.ok(!isDirty(draft(), config(), false));
    assert.ok(isDirty(draft({ shares: [share({ shareName: 'Docs2' })] }), config(), false));
    assert.ok(isDirty(draft({ users: [] }), config(), false));
    assert.ok(isDirty(draft(), config(), true));
  });
});

describe('win-share-settings/sharesOfUser', () => {
  it('lists the shared folders a user may open, whoever else may, whatever the case', () => {
    const media = {
      folderPath: 'C:\\Media',
      shareName: 'Media',
      users: [
        { name: 'Alice', permission: 'change' as const },
        { name: 'bob', permission: 'read' as const },
      ],
    };
    const shares = sharesOfUser(config({ shares: [config().shares[0], media] }), 'alice');
    assert.deepEqual(shares.map((s) => s.shareName), ['Docs', 'Media']);
    assert.deepEqual(sharesOfUser(config({ shares: [media] }), 'carol'), []);
  });
});

describe('win-share-settings/buildApplyRequest', () => {
  it('sends the folders trimmed and no users while that list did not change', () => {
    const { request, removedUsers } = buildApplyRequest(
      draft({ shares: [share({ shareName: ' Docs ' })] }),
      config(),
      false
    );
    assert.ok(request.kind === 'shares');
    assert.deepEqual(request.shares, [{ folderPath: HOME, shareName: 'Docs' }]);
    assert.ok(!('users' in request), 'the users are left out');
    assert.deepEqual(removedUsers, []);
  });

  it('sends the users with a password only where one was typed, and names who is dropped', () => {
    const { request, removedUsers } = buildApplyRequest(
      draft({
        users: [
          user(),
          user({ key: 3, name: 'bob', persisted: false, password: 'pw' }),
          user({ key: 4, name: 'carol', persisted: true }),
        ],
      }),
      config({ users: [{ name: 'alice' }, { name: 'dave' }] }),
      true
    );
    assert.ok(request.kind === 'shares');
    assert.deepEqual(request.users, [{ name: 'alice' }, { name: 'bob', password: 'pw' }, { name: 'carol' }]);
    assert.deepEqual(removedUsers, ['dave']);
  });
});
