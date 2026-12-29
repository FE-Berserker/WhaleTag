import assert from 'node:assert/strict';
import { promises as fs, realpathSync, type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CollectionTagEdit } from '../shared/ipc-types';
import { FOLDER_SIDECAR_FILE, META_DIR, type AggregatedSidecar } from '../shared/whale-meta';
import { setAllowedRoots, setReadOnlyRoots } from './allowed-roots';
import {
  editCollectionDirectoryTags, moveSidecar, readCollectionCommits, readSidecar, readSidecarsDetailed,
  removeSidecar, resolveSidecarOwnership, writeSidecar,
} from './sidecar';
import { entryIdentity } from './sidecar-identity';

const first = '1'.repeat(32);
const second = '2'.repeat(32);
let dir: string;
let wsd: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-commit-'));
  wsd = path.join(dir, META_DIR, FOLDER_SIDECAR_FILE);
  setAllowedRoots([dir]);
});

afterEach(async () => {
  setAllowedRoots([]);
  setReadOnlyRoots([]);
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function item(name: string): Promise<CollectionTagEdit> {
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, 'abc');
  const stat = await fs.stat(filePath);
  const identity = await entryIdentity(dir, name);
  assert.ok(identity);
  return { filePath, identity, tags: [], add: ['reviewed'], remove: [],
    mtime: stat.mtime.getTime(), size: stat.size, isDir: false };
}

function commit(edits: CollectionTagEdit[], id = first, guard: (edit: CollectionTagEdit) => void = () => {}) {
  return editCollectionDirectoryTags(edits, new Set(), async () => {}, guard, id);
}

async function aggregate(): Promise<AggregatedSidecar> {
  return JSON.parse(await fs.readFile(wsd, 'utf8'));
}

describe('atomic collection commit evidence', () => {
  it('publishes the label and evidence together, retaining only the latest operation per basename', async (t) => {
    const a = await item('__proto__');
    const b = await item('other.txt');
    const rename = fs.rename;
    let publications = 0;
    t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
      if (to === wsd) {
        publications++;
        const staged = JSON.parse(await fs.readFile(from, 'utf8')) as AggregatedSidecar;
        assert.deepEqual(staged.files['__proto__'].tags, ['reviewed']);
        assert.equal(Object.keys(staged.collectionCommits ?? {}).length, 2);
      }
      return rename(from, to);
    });
    await commit([a, b]);
    assert.equal(publications, 1);
    const names = ['__proto__', 'other.txt'];
    assert.deepEqual(await readCollectionCommits(dir, names, first), new Map([
      ['__proto__', { identity: a.identity, tags: ['reviewed'] }],
      ['other.txt', { identity: b.identity, tags: ['reviewed'] }],
    ]));
    assert.equal((await readCollectionCommits(dir, names, second)).size, 0);
    await commit([{ ...a, tags: ['reviewed'] }], second);
    assert.deepEqual([...(await readCollectionCommits(dir, names, first)).keys()], ['other.txt']);
    assert.deepEqual([...(await readCollectionCommits(dir, names, second)).keys()], ['__proto__']);
    assert.equal(publications, 2);
  });

  it('proves the last tag was cleared without retaining its name, reviving legacy data or migrating on read', async () => {
    const name = 'private.txt';
    const edit = await item(name);
    await writeSidecar(edit.filePath, { tags: ['old'] });
    await commit([{ ...edit, tags: ['old'], add: [], remove: ['old'] }]);
    const raw = await fs.readFile(wsd, 'utf8');
    for (const value of [name, dir, first, edit.identity!, 'old']) assert.ok(!raw.includes(value));
    assert.deepEqual((await aggregate()).files, {});
    const expected = new Map([[name, { identity: edit.identity, tags: [] }]]);
    const legacy = path.join(dir, META_DIR, name + '.json');
    await fs.writeFile(legacy, '{"tags":["old"]}');
    assert.equal(await readSidecar(edit.filePath), null);
    assert.deepEqual(await readCollectionCommits(dir, [name], first), expected);
    assert.equal(await fs.readFile(wsd, 'utf8'), raw);
    const sibling = await item('other.txt');
    await writeSidecar(sibling.filePath, { tags: ['other'] });
    await removeSidecar(sibling.filePath);
    assert.deepEqual(await readCollectionCommits(dir, [name], first), expected);
    await fs.rename(edit.filePath, path.join(dir, 'original.txt'));
    await fs.writeFile(edit.filePath, 'xyz');
    assert.equal((await readCollectionCommits(dir, [name], first)).size, 0);
    await removeSidecar(edit.filePath);
    await assert.rejects(fs.stat(wsd), { code: 'ENOENT' });
  });

  it('preserves sibling receipts on a restage, rejects changed metadata and never revives overwritten evidence', async () => {
    const a = await item('a');
    const b = await item('b');
    await commit([a]);
    const results = await commit([{ ...a, tags: ['reviewed'], add: ['next'] }, b], second, (edit) => {
      if (edit.filePath === a.filePath) throw new Error('replaced before rename');
    });
    assert.ok('error' in results[0]);
    assert.deepEqual([...(await readCollectionCommits(dir, ['a', 'b'], first)).keys()], ['a']);
    assert.deepEqual([...(await readCollectionCommits(dir, ['a', 'b'], second)).keys()], ['b']);
    const changed = await aggregate();
    changed.files.a.tags = ['external'];
    await fs.writeFile(wsd, JSON.stringify(changed));
    assert.equal((await readCollectionCommits(dir, ['a'], first)).size, 0);
    await writeSidecar(a.filePath, { tags: ['reviewed'] });
    assert.equal((await readCollectionCommits(dir, ['a'], first)).size, 0);
    assert.deepEqual((await readCollectionCommits(dir, ['b'], second)).get('b')?.tags, ['reviewed']);
    const moved = path.join(dir, 'moved');
    await fs.rename(b.filePath, moved);
    await moveSidecar(b.filePath, moved);
    assert.equal((await aggregate()).collectionCommits, undefined);
  });

  it('never confirms a namesake, a disputed owner or a transferred receipt', async () => {
    const a = await item('source.txt');
    const b = await item('other.txt');
    await commit([a, b]);
    const names = ['source.txt', 'target.txt', 'other.txt'];
    await fs.rename(a.filePath, path.join(dir, 'target.txt'));
    await fs.writeFile(a.filePath, 'xyz');
    const [issue] = (await readSidecarsDetailed(dir, names)).issues;
    assert.ok(issue?.kind === 'ownership');
    const othersOnly = new Map([['other.txt', { identity: b.identity, tags: ['reviewed'] }]]);
    assert.deepEqual(await readCollectionCommits(dir, names, first), othersOnly);
    const { dirPath, sourceName, targetName, token } = issue;
    const resolution = await resolveSidecarOwnership({ dirPath, sourceName, targetName, token, workflowValues: [] });
    assert.equal(resolution.status, 'resolved');
    assert.equal(Object.keys((await aggregate()).collectionCommits ?? {}).length, 1);
    assert.deepEqual(await readCollectionCommits(dir, names, first), othersOnly);
  });

  it('does not create, migrate, repair or trust an invalid or absent aggregate during lookup', async () => {
    await item('file');
    await assert.rejects(readCollectionCommits(dir, ['../outside'], first), /Invalid/);
    await assert.rejects(readCollectionCommits(dir, ['file'], 'invalid'), /Invalid/);
    assert.equal((await readCollectionCommits(dir, ['file'], first)).size, 0);
    await assert.rejects(fs.stat(path.dirname(wsd)), { code: 'ENOENT' });
    await fs.mkdir(path.dirname(wsd));
    const legacy = path.join(dir, META_DIR, 'file.json');
    await fs.writeFile(legacy, '{"tags":["reviewed"]}');
    setReadOnlyRoots([dir]);
    assert.equal((await readCollectionCommits(dir, ['file'], first)).size, 0);
    assert.deepEqual(await fs.readdir(path.dirname(wsd)), ['file.json']);
    await fs.writeFile(wsd, '{');
    await assert.rejects(readCollectionCommits(dir, ['file'], first), SyntaxError);
    assert.equal(await fs.readFile(wsd, 'utf8'), '{');
  });
});
