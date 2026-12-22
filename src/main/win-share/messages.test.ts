import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Module from 'node:module';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { WinShareDescriptor } from '../../shared/win-share-types';
import type { PowerShellRunResult } from './run';
import { setAllowedRoots } from '../allowed-roots';

/**
 * Messages of a shared folder against real temporary folders: the sharing
 * side (configured here) and a member side (a folder another WhaleTag
 * "shared", i.e. that holds a description file). PowerShell is never run; the
 * write probe is steered to imitate a read-only share.
 */

const TMP_USER_DATA = path.join(os.tmpdir(), `whaletag-share-messages-${process.pid}-${Date.now()}`);
fs.mkdirSync(TMP_USER_DATA, { recursive: true });
const stateFile = path.join(TMP_USER_DATA, 'share-messages.json');
const skip = process.platform !== 'win32' ? { skip: 'Windows only' } : {};

const electronStub: any = { app: { getPath: () => TMP_USER_DATA } };
let writable = true;

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  if (request === './run') {
    return {
      runPowerShellScript: async (): Promise<PowerShellRunResult> => {
        throw new Error('no PowerShell in these tests');
      },
    };
  }
  if (request === './board') {
    const real = originalLoad.apply(Module, [request, ...rest]);
    return { ...real, probeFolderWritable: async () => writable };
  }
  return originalLoad.apply(Module, [request, ...rest]);
};

type ConfigModule = typeof import('./config');
type MessagesModule = typeof import('./messages');
let config: ConfigModule;
let mod: MessagesModule;

let root: string;
/** The folder this computer shares. */
let folder: string;
/** A location inside the shared folder. */
let inner: string;
/** Somebody else's share, as opened over the network. */
let member: string;
/** An ordinary location. */
let outside: string;

const owner = os.userInfo().username;
const real = (p: string): string => fs.realpathSync.native(p);
/**
 * The temp folder in its canonical spelling. A GitHub Windows runner spells
 * `os.tmpdir()` by an 8.3 short name (`C:\Users\RUNNER~1\…`) while the code
 * under test hands `assertLocationPath` the native `realpath` result, which
 * is long: the folder registered one way and asked about the other, every
 * location was refused on CI and nowhere else (docs/09 §39).
 */
const tmp = real(os.tmpdir());
const descriptorFile = (p: string): string => path.join(p, '.whale', 'wss.json');

const foreign: WinShareDescriptor = {
  schema: 'whaletag-share/1',
  shareName: 'Docs',
  computerName: 'OFFICE',
  address: '\\\\OFFICE\\Docs',
  owner: 'kim',
  users: ['bob', 'carol'],
  createdAt: '2024-01-02T03:04:05.000Z',
  updatedAt: '2024-01-02T03:04:05.000Z',
};

const messageDir = (p: string): string => path.join(p, '.whale', 'messages');

function storedIds(p: string): string[] {
  const dir = messageDir(p);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort();
}

function deletionMarkers(p: string): string[] {
  const dir = messageDir(p);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.delete')).sort();
}

/** A file inside the shared folder, as the renderer would name it. */
const doc = (): string => path.join(real(folder), 'docs', 'a.txt');

const post = (locationPath: string, text: string, mentions: string[], file?: string) =>
  mod.postShareMessage({ locationPath, text, mentions, ...(file ? { file } : {}) });

before(async () => {
  config = await import('./config');
  mod = await import('./messages');
  root = fs.mkdtempSync(path.join(tmp, 'whaletag-share-messages-'));
  folder = path.join(root, 'share');
  inner = path.join(root, 'share', 'inner');
  member = path.join(root, 'member');
  outside = path.join(root, 'outside');
  for (const dir of [folder, inner, member, outside]) fs.mkdirSync(dir, { recursive: true });
  // A location path is only looked at when it is inside a configured
  // location (see assertLocationPath in share.ts); these folders are.
  setAllowedRoots([tmp]);
});

beforeEach(async () => {
  config.__resetWinShareConfigForTest();
  fs.rmSync(path.join(TMP_USER_DATA, config.WIN_SHARE_CONFIG_FILE), { force: true });
  fs.rmSync(stateFile, { force: true });
  for (const dir of [folder, member]) {
    fs.rmSync(path.join(dir, '.whale'), { recursive: true, force: true });
  }
  writable = true;
  mod.__resetShareMessageStateForTest(TMP_USER_DATA);
  await config.saveWinShareConfig({
    users: [{ name: 'bob' }, { name: 'carol' }],
    shares: [
      {
        folderPath: real(folder),
        shareName: 'Docs',
        users: [
          { name: 'bob', permission: 'read' },
          { name: 'carol', permission: 'change' },
        ],
      },
    ],
  });
  await fs.promises.mkdir(path.dirname(descriptorFile(member)), { recursive: true });
  await fs.promises.writeFile(descriptorFile(member), JSON.stringify(foreign));
});

after(() => {
  (Module as any)._load = originalLoad;
  setAllowedRoots([]);
  fs.rmSync(TMP_USER_DATA, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

describe('share messages: the sharing side', () => {
  it('is the owner itself, with its access users and a locked identity', skip, async () => {
    const view = await mod.getShareMessages({ locationPath: real(folder) });
    assert.equal(view.identity, owner);
    assert.equal(view.identityLocked, true);
    assert.equal(view.canWrite, true);
    assert.deepEqual(view.participants, [
      { name: owner, role: 'owner' },
      { name: 'bob', role: 'member' },
      { name: 'carol', role: 'member' },
    ]);
    assert.deepEqual(view.messages, []);
    assert.deepEqual(view.readIds, []);
  });

  it('keeps its own account when it is asked to choose another one', skip, async () => {
    await assert.rejects(
      mod.setShareMessageIdentity({ locationPath: real(folder), name: 'bob' }),
      /own Windows account/
    );
  });

  it('stores every message as its own file and lists them newest first', skip, async () => {
    await post(real(folder), 'second', ['bob']);
    await post(real(folder), 'third', ['carol', 'bob']);
    assert.equal(storedIds(folder).length, 2);

    const old = {
      schema: 'whaletag-share-message/1',
      id: 'm0000000-0000000000ff',
      author: 'bob',
      mentions: [owner],
      text: 'first',
      createdAt: '2020-01-01T00:00:00.000Z',
    };
    await fs.promises.writeFile(path.join(messageDir(folder), `${old.id}.json`), JSON.stringify(old));

    const view = await mod.getShareMessages({ locationPath: real(folder) });
    assert.equal(view.messages.length, 3);
    assert.deepEqual(
      view.messages.slice(0, 2).map((m) => m.text).sort(),
      ['second', 'third']
    );
    assert.equal(view.messages[2].text, 'first', 'the oldest comes last');
    for (const message of view.messages.slice(0, 2)) {
      assert.equal(message.author, owner);
      assert.equal(message.mentions.includes(owner), false);
      assert.match(message.id, /^[0-9a-z]+-[0-9a-f]{12}$/);
    }

    const stored = JSON.parse(
      fs.readFileSync(path.join(messageDir(folder), `${view.messages[0].id}.json`), 'utf8')
    );
    assert.equal(stored.schema, 'whaletag-share-message/1');
    assert.ok(Number.isFinite(Date.parse(stored.createdAt)));
  });

  it('refuses what is not a message and writes nothing', skip, async () => {
    const bad: unknown[] = [
      { locationPath: real(folder), text: 'hi', mentions: [] },
      { locationPath: real(folder), text: '   ', mentions: ['bob'] },
      { locationPath: real(folder), text: 'hi', mentions: [owner] },
      { locationPath: real(folder), text: 'hi', mentions: ['a@b'] },
      { locationPath: real(folder), text: 'hi', mentions: ['bob'], file: real(outside) },
      { locationPath: real(folder), text: 'hi', mentions: ['bob'], file: 42 },
      { locationPath: real(folder), text: 'hi', mentions: ['bob'], file: '.\\a.txt' },
      { locationPath: outside, text: 'hi', mentions: ['bob'] },
      { text: 'hi', mentions: ['bob'] },
      null,
      'x',
    ];
    for (const item of bad) {
      await assert.rejects(async () => {
        await mod.postShareMessage(item);
      }, JSON.stringify(item));
    }
    assert.deepEqual(storedIds(folder), []);
    await assert.rejects(mod.getShareMessages({ locationPath: real(outside) }), /no share/);
    await assert.rejects(mod.getShareMessages(null), /Invalid message request/);
  });
});

describe('share messages: about a file', () => {
  it('stores the file relative to the shared folder, from anywhere around or inside it', skip, async () => {
    await post(real(folder), 'look here', ['bob'], doc());
    await post(real(inner), 'inside', ['carol'], path.join(real(inner), 'x.txt'));

    const all = await mod.getShareMessages({ locationPath: real(folder) });
    assert.deepEqual(
      all.messages.map((m) => [m.text, m.file]).sort(),
      [
        ['inside', 'inner\\x.txt'],
        ['look here', 'docs\\a.txt'],
      ]
    );

    // The spelling of the caller does not matter.
    const about = await mod.getShareMessages({ locationPath: real(folder), file: doc().toUpperCase() });
    assert.deepEqual(
      about.messages.map((m) => m.text),
      ['look here']
    );

    const fromInner = await mod.getShareMessages({
      locationPath: real(inner),
      file: path.join(real(inner), 'x.txt'),
    });
    assert.deepEqual(
      fromInner.messages.map((m) => [m.text, m.file]),
      [['inside', 'inner\\x.txt']]
    );
  });

  it('does not show a damaged or foreign file, nor one stored under another id', skip, async () => {
    await fs.promises.mkdir(messageDir(folder), { recursive: true });
    const files: Record<string, unknown> = {
      'm0000001-000000000001.json': { schema: 'whaletag-share-message/1', text: 'no id inside' },
      'm0000002-000000000002.json': 'not json',
      'm0000003-000000000003.json': {
        schema: 'whaletag-share-message/1',
        id: 'm0000009-000000000009',
        author: 'bob',
        mentions: [owner],
        text: 'id differs from the file name',
        createdAt: '2024-01-02T03:04:05.000Z',
      },
      'm0000004-000000000004.json': { schema: 'something/else', id: 'm0000004-000000000004' },
      'notes.txt': 'ignored',
    };
    for (const [name, body] of Object.entries(files)) {
      await fs.promises.writeFile(path.join(messageDir(folder), name), JSON.stringify(body));
    }
    const view = await mod.getShareMessages({ locationPath: real(folder) });
    assert.deepEqual(view.messages, []);
  });

  it('keeps a board of its own for a shared folder that lies inside another', skip, async () => {
    const nested = path.join(folder, 'nested');
    fs.rmSync(nested, { recursive: true, force: true });
    fs.mkdirSync(nested, { recursive: true });
    await config.saveWinShareConfig({
      users: [{ name: 'bob' }, { name: 'carol' }],
      shares: [
        { folderPath: real(folder), shareName: 'Docs', users: [{ name: 'bob', permission: 'read' as const }] },
        { folderPath: real(nested), shareName: 'Nested', users: [{ name: 'carol', permission: 'read' as const }] },
      ],
    });
    await post(real(folder), 'outer note', ['bob']);
    await post(real(nested), 'inner note', ['carol'], path.join(real(nested), 'n.txt'));

    // The outer location's board is the outer share's, with its own people.
    const outer = await mod.getShareMessages({ locationPath: real(folder) });
    assert.deepEqual(outer.messages.map((m) => m.text), ['outer note']);
    assert.deepEqual(
      outer.participants.map((p) => p.name),
      [owner, 'bob']
    );

    // A file in the nested shared folder belongs to the nested board.
    const innerView = await mod.getShareMessages({ locationPath: real(nested) });
    assert.deepEqual(
      innerView.messages.map((m) => [m.text, m.file]),
      [['inner note', 'n.txt']]
    );
    assert.deepEqual(
      innerView.participants.map((p) => p.name),
      [owner, 'carol']
    );
    assert.equal(storedIds(folder).length, 1);
    assert.equal(storedIds(nested).length, 1);
    fs.rmSync(nested, { recursive: true, force: true });
  });
});

describe("share messages: on somebody else's share", () => {
  it('asks who is posting before the first message, and remembers it', skip, async () => {
    const first = await mod.getShareMessages({ locationPath: member });
    assert.equal(first.identity, null);
    assert.equal(first.identityLocked, false);
    assert.equal(first.canWrite, true);
    assert.deepEqual(first.participants, [
      { name: 'kim', role: 'owner' },
      { name: 'bob', role: 'member' },
      { name: 'carol', role: 'member' },
    ]);
    await assert.rejects(post(member, 'hi', ['kim']), /Choose an account/);

    await assert.rejects(
      mod.setShareMessageIdentity({ locationPath: member, name: 'kim' }),
      /whoever shares the folder/
    );
    await assert.rejects(
      mod.setShareMessageIdentity({ locationPath: member, name: '' }),
      /Invalid account name/
    );
    assert.deepEqual(storedIds(member), []);

    // Spelled as the owner of the share wrote it, not as typed here.
    const chosen = await mod.setShareMessageIdentity({ locationPath: member, name: ' Bob ' });
    assert.equal(chosen.identity, 'bob');

    // Another session of this WhaleTag still knows.
    mod.__resetShareMessageStateForTest(TMP_USER_DATA);
    const posted = await post(member, 'hi', ['kim']);
    assert.deepEqual(
      posted.messages.map((m) => [m.text, m.author, m.mentions]),
      [['hi', 'bob', ['kim']]]
    );
    assert.deepEqual(storedIds(member), [posted.messages[0].id]);
  });

  it('marks messages read for this account and keeps it across sessions', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const posted = await post(member, 'one', ['carol']);
    const latest = await post(member, 'two', ['carol']);
    const byText = (text: string) => {
      const message = latest.messages.find((m) => m.text === text);
      assert.ok(message, text);
      return message;
    };
    const newest = byText('two');
    const older = byText('one');
    assert.equal(posted.messages.some((m) => m.id === newest.id), false);

    const read = await mod.readShareMessages({
      locationPath: member,
      // Not a number, not a path: only what is spelled like a message id is kept.
      ids: [newest.id, newest.id, 7, 'never-posted', '..\\wss', 'm0000000-0000000000ff'],
    });
    assert.deepEqual(read.readIds, [newest.id, 'm0000000-0000000000ff']);

    const again = await mod.readShareMessages({ locationPath: member, ids: [newest.id, older.id] });
    assert.deepEqual(again.readIds, [newest.id, 'm0000000-0000000000ff', older.id]);

    const onDisk = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(onDisk.version, 1);
    assert.deepEqual(onDisk.shares[real(member).toLowerCase()], {
      identity: 'bob',
      readIds: [newest.id, 'm0000000-0000000000ff', older.id],
    });
    mod.__resetShareMessageStateForTest(TMP_USER_DATA);
    const reloaded = await mod.getShareMessages({ locationPath: member });
    assert.deepEqual(reloaded.readIds, [newest.id, 'm0000000-0000000000ff', older.id]);
    assert.equal(reloaded.identity, 'bob');
  });

  it('refuses to post on a share this account may only read', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    writable = false;
    mod.__resetShareMessageStateForTest(TMP_USER_DATA);
    const view = await mod.getShareMessages({ locationPath: member });
    assert.equal(view.canWrite, false);
    assert.equal(view.identity, 'bob', 'the account was kept');
    await assert.rejects(post(member, 'hi', ['kim']), /only read/);
    assert.deepEqual(storedIds(member), []);
  });
});

describe('share messages: payloads', () => {
  it('refuses what is not a request', skip, async () => {
    for (const item of [null, 'x', [], 7]) {
      await assert.rejects(mod.getShareMessages(item), /Invalid message request/);
      await assert.rejects(mod.postShareMessage(item), /Invalid message request/);
      await assert.rejects(mod.readShareMessages(item), /Invalid message request/);
      await assert.rejects(mod.deleteShareMessage(item), /Invalid message request/);
      await assert.rejects(mod.setShareMessageIdentity(item), /Invalid message request/);
    }
    await assert.rejects(mod.readShareMessages({ locationPath: member, ids: 'x' }), /Invalid message ids/);
    await assert.rejects(mod.deleteShareMessage({ locationPath: member, id: 'x' }), /Invalid message id/);
    await assert.rejects(
      mod.deleteShareMessage({ locationPath: member, id: '..\\wss' }),
      /Invalid message id/
    );
    await assert.rejects(
      mod.getShareMessages({ locationPath: path.join(member, '.whale', 'messages') }),
      /Invalid location path/
    );
  });
});

describe('share messages: deleting', () => {
  /** A message as `author` left it in a share, addressed to `to`. */
  const leftBy = async (
    author: string,
    to: string,
    id: string,
    text: string,
    where: string
  ): Promise<void> => {
    await fs.promises.mkdir(messageDir(where), { recursive: true });
    await fs.promises.writeFile(
      path.join(messageDir(where), `${id}.json`),
      JSON.stringify({
        schema: 'whaletag-share-message/1',
        id,
        author,
        mentions: [to],
        text,
        createdAt: '2024-01-02T03:04:05.000Z',
      })
    );
  };
  const fileOf = (where: string, id: string): string => path.join(messageDir(where), `${id}.json`);

  it('hides a received message for the sharing side without deleting the shared file', skip, async () => {
    const theirs = 'm0000001-000000000001';
    await leftBy('bob', owner, theirs, 'from bob', folder);
    await leftBy(owner, 'carol', 'm0000002-000000000002', 'own', folder);
    await mod.readShareMessages({ locationPath: real(folder), ids: [theirs] });

    const view = await mod.deleteShareMessage({ locationPath: real(folder), id: theirs });
    assert.deepEqual(view.messages.map((m) => m.text), ['own']);
    assert.deepEqual(view.readIds, [], 'the read mark went with the message');
    assert.equal(fs.existsSync(fileOf(folder, theirs)), true, 'Bob can still read it');
    assert.equal(deletionMarkers(folder).length, 1);
    const marker = path.join(messageDir(folder), deletionMarkers(folder)[0]);
    assert.equal(fs.readFileSync(marker, 'utf8'), '', 'a marker carries no message or identity content');

    // Gone already: no error, and nothing else is touched.
    const again = await mod.deleteShareMessage({ locationPath: real(folder), id: theirs });
    assert.deepEqual(again.messages.map((m) => m.text), ['own']);
    assert.equal(fs.existsSync(fileOf(folder, 'm0000002-000000000002')), true);
  });

  it('answers about one file afterwards, as asked', skip, async () => {
    await fs.promises.mkdir(path.join(folder, 'docs'), { recursive: true });
    await post(real(folder), 'look here', ['bob'], doc());
    await post(real(folder), 'in general', ['bob']);
    const all = await mod.getShareMessages({ locationPath: real(folder) });
    const aboutDoc = all.messages.find((m) => m.file !== undefined);
    assert.ok(aboutDoc);
    const view = await mod.deleteShareMessage({
      locationPath: real(folder),
      id: aboutDoc.id,
      file: doc(),
    });
    assert.deepEqual(view.messages, [], 'still asked about the file, which has no message now');
  });

  it('keeps a sender deletion visible to the recipient until both delete it', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const own = await post(member, 'mine', ['carol']);
    const mine = own.messages.find((m) => m.text === 'mine');
    assert.ok(mine);

    const view = await mod.deleteShareMessage({ locationPath: member, id: mine.id });
    assert.deepEqual(view.messages, []);
    assert.equal(fs.existsSync(fileOf(member, mine.id)), true);
    assert.equal(deletionMarkers(member).length, 1);

    // The tombstone is shared and identity-specific, not a transient local filter.
    mod.__resetShareMessageStateForTest(TMP_USER_DATA);
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    assert.deepEqual((await mod.getShareMessages({ locationPath: member })).messages, []);
    await mod.setShareMessageIdentity({ locationPath: member, name: 'carol' });
    const received = await mod.getShareMessages({ locationPath: member });
    assert.deepEqual(received.messages.map((m) => m.text), ['mine']);

    const gone = await mod.deleteShareMessage({ locationPath: member, id: mine.id });
    assert.deepEqual(gone.messages, []);
    assert.equal(fs.existsSync(fileOf(member, mine.id)), false, 'the last participant removed the content');
    assert.deepEqual(deletionMarkers(member), [], 'identity markers are reclaimed with the content');
  });

  it('waits for every recipient before permanently deleting a multi-recipient message', skip, async () => {
    const withDave = { ...foreign, users: ['bob', 'carol', 'dave'] };
    await fs.promises.writeFile(descriptorFile(member), JSON.stringify(withDave));
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const posted = await post(member, 'for two', ['carol', 'dave']);
    const id = posted.messages[0]?.id;
    assert.ok(id);

    await mod.deleteShareMessage({ locationPath: member, id });
    await mod.setShareMessageIdentity({ locationPath: member, name: 'carol' });
    await mod.deleteShareMessage({ locationPath: member, id });
    assert.equal(fs.existsSync(fileOf(member, id)), true, 'Dave has not deleted it');
    await mod.setShareMessageIdentity({ locationPath: member, name: 'dave' });
    assert.deepEqual((await mod.getShareMessages({ locationPath: member })).messages.map((m) => m.id), [id]);

    await mod.deleteShareMessage({ locationPath: member, id });
    assert.equal(fs.existsSync(fileOf(member, id)), false);
  });

  it('retries a failed final unlink without breaking writable reads', skip, async (t) => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const posted = await post(member, 'retry cleanup', ['carol']);
    const id = posted.messages[0]?.id;
    assert.ok(id);
    const file = fileOf(member, id);
    await mod.deleteShareMessage({ locationPath: member, id });
    await mod.setShareMessageIdentity({ locationPath: member, name: 'carol' });

    const originalUnlink = fs.promises.unlink.bind(fs.promises);
    let unlinks = 0;
    t.mock.method(fs.promises, 'unlink', async (target: fs.PathLike) => {
      if (target === file) {
        unlinks += 1;
        const error = new Error('busy') as NodeJS.ErrnoException;
        error.code = 'EPERM';
        throw error;
      }
      return originalUnlink(target);
    });
    t.mock.method(console, 'warn', () => undefined);
    await assert.rejects(mod.deleteShareMessage({ locationPath: member, id }), /busy/);
    assert.equal(fs.existsSync(file), true, 'the failed unlink left the content');
    assert.equal(deletionMarkers(member).length, 2);

    const pending = await mod.getShareMessages({ locationPath: member });
    assert.deepEqual(pending.messages, [], 'retired content stays hidden while cleanup retries');
    assert.equal(fs.existsSync(file), true);
    assert.ok(unlinks >= 2);
    t.mock.restoreAll();

    await mod.getShareMessages({ locationPath: member });
    assert.equal(fs.existsSync(file), false, 'a later read retried the final unlink');
    assert.deepEqual(deletionMarkers(member), []);
  });

  it('reclaims a fully deleted message older than the 2000-message display window', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const posted = await post(member, 'old note', ['carol']);
    const id = posted.messages[0]?.id;
    assert.ok(id);
    await mod.deleteShareMessage({ locationPath: member, id });
    await mod.setShareMessageIdentity({ locationPath: member, name: 'carol' });
    const originalUnlink = fs.promises.unlink.bind(fs.promises);
    const mocked = fs.promises.unlink;
    fs.promises.unlink = async (target: fs.PathLike) => {
      if (target === fileOf(member, id)) {
        const error = new Error('locked') as NodeJS.ErrnoException;
        error.code = 'EPERM';
        throw error;
      }
      return originalUnlink(target);
    };
    try {
      await assert.rejects(mod.deleteShareMessage({ locationPath: member, id }), /locked/);
    } finally {
      fs.promises.unlink = mocked;
    }

    for (let index = 0; index < 2000; index += 1) {
      const newerId = `mzzzzzzzz-${index.toString(16).padStart(12, '0')}`;
      await fs.promises.writeFile(
        fileOf(member, newerId),
        JSON.stringify({
          schema: 'whaletag-share-message/1',
          id: newerId,
          author: 'bob',
          mentions: ['carol'],
          text: `newer ${index}`,
          createdAt: new Date(index).toISOString(),
        })
      );
    }
    const view = await mod.getShareMessages({ locationPath: member });
    assert.equal(view.messages.length, 2000);
    assert.equal(fs.existsSync(fileOf(member, id)), false);
    assert.equal(deletionMarkers(member).some((name) => name.startsWith(`${id}.`)), false);
  });

  it('does not wait forever for a recipient who was removed from the share', skip, async () => {
    const withDave = { ...foreign, users: ['bob', 'carol', 'dave'] };
    await fs.promises.writeFile(descriptorFile(member), JSON.stringify(withDave));
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const posted = await post(member, 'before dave left', ['carol', 'dave']);
    const id = posted.messages[0]?.id;
    assert.ok(id);
    await mod.deleteShareMessage({ locationPath: member, id });
    await mod.setShareMessageIdentity({ locationPath: member, name: 'carol' });
    await mod.deleteShareMessage({ locationPath: member, id });
    assert.equal(fs.existsSync(fileOf(member, id)), true, 'Dave still had access at this point');

    await fs.promises.writeFile(
      descriptorFile(member),
      JSON.stringify({ ...foreign, users: ['bob', 'carol'] })
    );
    await mod.getShareMessages({ locationPath: member });
    assert.equal(fs.existsSync(fileOf(member, id)), false);
    assert.deepEqual(deletionMarkers(member), []);
  });

  it('finishes existing tombstones even after every participant was removed', skip, async (t) => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const posted = await post(member, 'both answered before leaving', ['carol']);
    const id = posted.messages[0]?.id;
    assert.ok(id);
    await mod.deleteShareMessage({ locationPath: member, id });
    await mod.setShareMessageIdentity({ locationPath: member, name: 'carol' });
    const originalUnlink = fs.promises.unlink.bind(fs.promises);
    t.mock.method(fs.promises, 'unlink', async (target: fs.PathLike) => {
      if (target === fileOf(member, id)) {
        const error = new Error('busy') as NodeJS.ErrnoException;
        error.code = 'EPERM';
        throw error;
      }
      return originalUnlink(target);
    });
    await assert.rejects(mod.deleteShareMessage({ locationPath: member, id }), /busy/);
    t.mock.restoreAll();

    await fs.promises.writeFile(descriptorFile(member), JSON.stringify({ ...foreign, users: [] }));
    await mod.getShareMessages({ locationPath: member });
    assert.equal(fs.existsSync(fileOf(member, id)), false);
    assert.deepEqual(deletionMarkers(member), []);
  });

  it('rejects mentions outside the share in the main process', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    await assert.rejects(post(member, 'unknown recipient', ['nobody']), /not in this share/);
    assert.deepEqual(storedIds(member), []);
  });

  it('rejects posting under an account that was removed from the share', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    await fs.promises.writeFile(
      descriptorFile(member),
      JSON.stringify({ ...foreign, users: ['carol'] })
    );
    await assert.rejects(post(member, 'stale identity', ['carol']), /no longer in this share/);
    assert.deepEqual(storedIds(member), []);
  });

  it('keeps legacy descriptors without an access-user list writable', skip, async () => {
    await fs.promises.writeFile(descriptorFile(member), JSON.stringify({ ...foreign, users: [] }));
    await mod.setShareMessageIdentity({ locationPath: member, name: 'legacy-bob' });
    const view = await post(member, 'legacy names are still allowed', ['legacy-carol']);
    assert.equal(view.messages[0]?.author, 'legacy-bob');
    assert.deepEqual(view.messages[0]?.mentions, ['legacy-carol']);
  });

  it('does not let a nonparticipant sharing-side owner delete a conversation', skip, async () => {
    const id = 'm0000005-000000000005';
    await leftBy('bob', 'carol', id, 'not for the owner', folder);
    await assert.rejects(
      mod.deleteShareMessage({ locationPath: real(folder), id }),
      /sent to or by this account/
    );
    assert.equal(fs.existsSync(fileOf(folder, id)), true);
    assert.deepEqual(deletionMarkers(folder), []);
  });

  it('does not let a member delete an unrelated conversation', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const id = 'm0000003-000000000003';
    await leftBy('carol', 'kim', id, 'not for bob', member);
    await assert.rejects(
      mod.deleteShareMessage({ locationPath: member, id }),
      /sent to or by this account/
    );
    assert.equal(fs.existsSync(fileOf(member, id)), true);
    assert.deepEqual(deletionMarkers(member), []);
  });

  it('refuses to delete on a share this account may only read', skip, async () => {
    await mod.setShareMessageIdentity({ locationPath: member, name: 'bob' });
    const own = await post(member, 'mine', ['kim']);
    writable = false;
    mod.__resetShareMessageStateForTest(TMP_USER_DATA);
    await assert.rejects(
      mod.deleteShareMessage({ locationPath: member, id: own.messages[0].id }),
      /only read/
    );
    assert.deepEqual(storedIds(member), [own.messages[0].id]);
  });

  it('leaves a file that is not a message alone', skip, async () => {
    await fs.promises.mkdir(messageDir(folder), { recursive: true });
    const odd = path.join(messageDir(folder), 'm0000004-000000000004.json');
    await fs.promises.writeFile(odd, 'not json');
    await mod.deleteShareMessage({ locationPath: real(folder), id: 'm0000004-000000000004' });
    assert.equal(fs.readFileSync(odd, 'utf8'), 'not json');
  });
});
