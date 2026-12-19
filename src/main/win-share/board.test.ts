import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SHARE_DESCRIPTOR_SCHEMA } from '../../shared/win-share-rules';
import type { WinShareConfig, WinShareDescriptor } from '../../shared/win-share-types';
import { FOLDER_SHARE_FILE } from '../../shared/whale-meta';
import { readSidecar } from '../sidecar';
import {
  classifyShareLocation,
  forgetWritableProbes,
  rememberWritable,
  relatedShares,
  probeFolderWritable,
  readShareDescriptor,
  rememberedWritable,
  removeShareDescriptor,
  shareDescriptorPath,
  shareRoleOf,
  writeShareDescriptor,
} from './board';

/**
 * The share description a sharing WhaleTag leaves in the shared folder, and
 * how a location is recognised as the shared folder (admin side) or a folder
 * somebody else shares (member side). Nothing here touches Windows shares.
 */

const skip = process.platform !== 'win32' ? { skip: 'Windows only' } : {};

let dir = '';
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whaletag-win-share-board-'));
});
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

let folder = '';
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(dir, 'folder-'));
});

const descriptor = (over: Partial<WinShareDescriptor> = {}): WinShareDescriptor => ({
  schema: SHARE_DESCRIPTOR_SCHEMA,
  shareName: 'Docs',
  computerName: 'OFFICE',
  address: '\\\\OFFICE\\Docs',
  owner: 'kim',
  users: ['bob'],
  createdAt: '2026-12-18T01:00:00.000Z',
  updatedAt: '2026-12-18T02:00:00.000Z',
  ...over,
});

/**
 * A config that shares `<dir>/shared/docs` and, after it, every
 * `[folderPath, users[]]` pair given.
 */
const config = (...pairs: [string, string[]][]): WinShareConfig => ({
  users: [],
  shares: [
    { folderPath: path.join(dir, 'shared', 'docs'), shareName: 'Docs', users: [] },
    ...sharesOf(...pairs).shares,
  ],
});

/** The shared folders of `config`, as `[folderPath, users[]]` pairs. */
const sharesOf = (...pairs: [string, string[]][]): Pick<WinShareConfig, 'shares'> => ({
  shares: pairs.map(([folderPath, users]) => ({
    folderPath,
    shareName: path.basename(folderPath),
    users: users.map((name) => ({ name, permission: 'read' as const })),
  })),
});

/** Makes `<folder>/.whale` a link to `target`, the way a synced folder may arrive. */
function linkMetaDir(): string {
  const target = fs.mkdtempSync(path.join(dir, 'link-target-'));
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(folder, '.whale'), 'junction');
  return target;
}

describe('share descriptor', () => {
  it('is written under the shared folder and read back unchanged', async () => {
    assert.equal(shareDescriptorPath(folder), path.join(folder, '.whale', FOLDER_SHARE_FILE));
    await writeShareDescriptor(folder, descriptor());
    const raw = fs.readFileSync(shareDescriptorPath(folder), 'utf8');
    assert.deepEqual(JSON.parse(raw), descriptor());
    assert.deepEqual(await readShareDescriptor(folder), descriptor());
  });

  it('answers null when there is none, or when the file is damaged or not ours', async () => {
    assert.equal(await readShareDescriptor(folder), null);
    await fs.promises.mkdir(path.join(folder, '.whale'));
    const file = shareDescriptorPath(folder);
    fs.writeFileSync(file, '{ not json');
    assert.equal(await readShareDescriptor(folder), null);
    fs.writeFileSync(file, JSON.stringify({ ...descriptor(), schema: 'some-other-app/1' }));
    assert.equal(await readShareDescriptor(folder), null);
    fs.writeFileSync(file, JSON.stringify({ schema: SHARE_DESCRIPTOR_SCHEMA, shareName: 'Docs' }));
    assert.equal(await readShareDescriptor(folder), null);
  });

  it('is removed without touching anything else', async () => {
    await writeShareDescriptor(folder, descriptor());
    const other = path.join(folder, '.whale', 'other.json');
    fs.writeFileSync(other, '{}');
    await removeShareDescriptor(folder);
    assert.equal(fs.existsSync(shareDescriptorPath(folder)), false);
    assert.equal(fs.existsSync(other), true);
    await removeShareDescriptor(folder); // a second call is harmless
  });

  it('is neither written nor read through a .whale junction', skip, async () => {
    const target = linkMetaDir();
    const theirs = path.join(target, FOLDER_SHARE_FILE);
    fs.writeFileSync(theirs, 'keep');
    await assert.rejects(writeShareDescriptor(folder, descriptor()));
    assert.equal(fs.readFileSync(theirs, 'utf8'), 'keep');
    assert.equal(await readShareDescriptor(folder), null);
    await removeShareDescriptor(folder);
    assert.equal(fs.readFileSync(theirs, 'utf8'), 'keep');
  });

  it('survives the legacy-sidecar migration when the folder is opened', async () => {
    await writeShareDescriptor(folder, descriptor());
    // A real legacy sidecar forces the one-time migration pass to run, which
    // folds every other `<name>.json` in `.whale` into wsd.json and deletes it.
    fs.writeFileSync(
      path.join(folder, '.whale', 'legacy.txt.json'),
      JSON.stringify({ tags: ['old'] })
    );
    await readSidecar(path.join(folder, 'legacy.txt'));
    assert.equal(fs.existsSync(path.join(folder, '.whale', 'legacy.txt.json')), false);
    assert.deepEqual(await readShareDescriptor(folder), descriptor());
    const wsdRaw = JSON.parse(fs.readFileSync(path.join(folder, '.whale', 'wsd.json'), 'utf8'));
    assert.equal(
      FOLDER_SHARE_FILE.slice(0, -'.json'.length) in wsdRaw.files,
      false,
      'no phantom file entry'
    );
  });
});

describe('classifyShareLocation', () => {
  // Resolved per test: `dir` only exists once the `before` hook has run.
  const shared = () => path.join(dir, 'shared', 'docs');
  const member = descriptor();

  it('is the admin side when the shared folder is the location or lies inside it', () => {
    assert.deepEqual(classifyShareLocation(shared(), config(), null), { kind: 'admin', folderPath: shared() });
    assert.deepEqual(classifyShareLocation(path.join(dir, 'shared'), config(), null), {
      kind: 'admin',
      folderPath: shared(),
    });
    assert.deepEqual(classifyShareLocation(path.join(shared(), 'study'), config(), null), {
      kind: 'admin',
      folderPath: shared(),
    });
    assert.deepEqual(classifyShareLocation(shared().toUpperCase(), config(), null), {
      kind: 'admin',
      folderPath: shared(),
    });
  });

  it('is the member side for a folder another computer shares, and the admin side still wins', () => {
    assert.deepEqual(classifyShareLocation(path.join(dir, 'elsewhere'), config(), member), {
      kind: 'member',
      descriptor: member,
    });
    assert.deepEqual(classifyShareLocation(shared(), config(), member), {
      kind: 'admin',
      folderPath: shared(),
    });
  });

  it('is nothing for an ordinary location, or when no folder is shared', () => {
    assert.equal(classifyShareLocation(path.join(dir, 'elsewhere'), config(), null), null);
    assert.equal(classifyShareLocation(shared(), { users: [], shares: [] }, null), null);
    assert.deepEqual(classifyShareLocation(shared(), { users: [], shares: [] }, member), {
      kind: 'member',
      descriptor: member,
    });
  });

  it('does not mistake a sibling whose name starts like the shared folder', () => {
    assert.equal(classifyShareLocation(`${shared()}2`, config(), null), null);
  });

  it('answers with the closest shared folder when one lies inside another', () => {
    const study = path.join(shared(), 'study');
    const nested = config([study, []]);
    assert.deepEqual(classifyShareLocation(path.join(study, 'a'), nested, null), {
      kind: 'admin',
      folderPath: study,
    });
    assert.deepEqual(classifyShareLocation(path.join(shared(), 'notes'), nested, null), {
      kind: 'admin',
      folderPath: shared(),
    });
    // Above both: the folder that is shared as a whole is the closer one.
    assert.deepEqual(classifyShareLocation(path.join(dir, 'shared'), nested, null), {
      kind: 'admin',
      folderPath: shared(),
    });
  });
});

describe('shareRoleOf', () => {
  it('reads the description from the folder itself: a location is a member once it has one', async () => {
    const none: WinShareConfig = { users: [], shares: [] };
    assert.equal(await shareRoleOf(folder, none), null);
    await writeShareDescriptor(folder, descriptor());
    assert.deepEqual(await shareRoleOf(folder, none), { kind: 'member', descriptor: descriptor() });
  });

  it('lets the config win: a folder this computer shares is the admin side whatever it carries', async () => {
    await writeShareDescriptor(folder, descriptor());
    assert.deepEqual(await shareRoleOf(folder, config([folder, []])), { kind: 'admin', folderPath: folder });
  });
});

describe('relatedShares', () => {
  // Resolved per test: `dir` only exists once the `before` hook has run.
  const docs = () => path.join(dir, 'shared', 'docs');
  const photos = () => path.join(dir, 'shared', 'photos');
  const study = () => path.join(docs(), 'study');
  const folders = (location: string, cfg: WinShareConfig): string[] =>
    relatedShares(location, cfg).map((s) => s.folderPath);

  it('lists nothing for a location no shared folder is around or inside', () => {
    assert.deepEqual(folders(path.join(dir, 'elsewhere'), config([photos(), []])), []);
  });

  it('lists the shared folders inside the location, the topmost first and equals by folder', () => {
    const cfg = config([study(), []], [photos(), []]);
    assert.deepEqual(folders(path.join(dir), cfg), [docs(), photos(), study()]);
    assert.deepEqual(folders(path.join(dir, 'shared'), cfg), [docs(), photos(), study()]);
  });

  it('lists the shared folders around the location, the closest first, before those inside it', () => {
    const cfg = config([study(), []]);
    assert.deepEqual(folders(path.join(study(), 'a'), cfg), [study(), docs()]);
    assert.deepEqual(folders(path.join(docs(), 'notes'), cfg), [docs()]);
    assert.deepEqual(folders(docs(), cfg), [docs(), study()]);
  });

  it('gives each shared folder back as it is stored', () => {
    const cfg = config();
    const stored = cfg.shares;
    assert.equal(relatedShares(docs(), cfg)[0], stored[0]);
    assert.equal(relatedShares(path.join(study(), 'a'), config([study(), []]))[0].shareName, 'study');
  });
});

describe('probeFolderWritable', () => {
  it('is true for an ordinary folder and leaves nothing behind', async () => {
    assert.equal(await probeFolderWritable(folder), true);
    await probeFolderWritable(folder);
    assert.deepEqual(fs.readdirSync(path.join(folder, '.whale')), []);
  });

  it('is false when the folder does not exist or is a file', async () => {
    const missing = path.join(folder, 'missing');
    assert.equal(await probeFolderWritable(missing), false);
    assert.equal(fs.existsSync(missing), false, 'the probe must not create the folder');
    const file = path.join(folder, 'file.txt');
    fs.writeFileSync(file, 'x');
    assert.equal(await probeFolderWritable(file), false);
  });

  it('is false when .whale is a junction, and writes nothing into the target', skip, async () => {
    const target = linkMetaDir();
    assert.equal(await probeFolderWritable(folder), false);
    assert.deepEqual(fs.readdirSync(target), []);
  });
});

describe('rememberedWritable', () => {
  it('keeps one answer per folder, at most a few, and forgets them all on request', () => {
    forgetWritableProbes();
    assert.equal(rememberedWritable('C:\\Docs'), null);
    rememberWritable('C:\\Docs', false);
    rememberWritable('C:\\Photos', true);
    assert.equal(rememberedWritable('C:\\Docs'), false);
    assert.equal(rememberedWritable('C:\\Photos'), true);
    assert.equal(rememberedWritable('C:\\Music'), null);
    // The oldest answer goes when the list is full; the recent ones stay.
    for (let i = 0; i < 20; i += 1) rememberWritable(`C:\\Share${i}`, true);
    assert.equal(rememberedWritable('C:\\Docs'), null);
    assert.equal(rememberedWritable('C:\\Photos'), null);
    assert.equal(rememberedWritable('C:\\Share19'), true);
    forgetWritableProbes();
    assert.equal(rememberedWritable('C:\\Share19'), null);
  });
});
