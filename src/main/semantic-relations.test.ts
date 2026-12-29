import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { existsSync, promises as fsp, renameSync, symlinkSync } from 'fs';
import {
  deleteSemanticRelation,
  deleteSemanticRelations,
  inspectSemanticRelationPaths,
  readSemanticRelations,
  upsertSemanticRelation,
  _setSemanticRelationsBeforePublishForTest,
} from './semantic-relations';
import { LOCATION_RELATIONS_FILE, META_DIR } from '../shared/whale-meta';
import type { SemanticRelationType } from '../shared/semantic-relations';
import { tryFileSymlink } from './test-support/file-symlink';

const tmpDir = () => fsp.mkdtemp(path.join(os.tmpdir(), 'whale-relations-'));
const storePath = (root: string) => path.join(root, META_DIR, LOCATION_RELATIONS_FILE);
const tag = (value: string) => ({ kind: 'tag', tag: value }) as const;
const file = (value: string) => ({ kind: 'file', path: value }) as const;
const directory = (value: string) => ({ kind: 'directory', path: value }) as const;
const draft = (sourceTag: string, targetTag: string, type: SemanticRelationType) => ({
  source: tag(sourceTag), target: tag(targetTag), type,
});

describe('location semantic relationships (wrel.json)', () => {
  it('creates, edits, preserves, and deletes statements sparsely', async () => {
    const root = await tmpDir();
    try {
      const first = await upsertSemanticRelation(root, draft('Music', 'Classical', 'broader'));
      const second = await upsertSemanticRelation(root, draft('Score', 'Theory', 'references'));
      assert.match(first.id, /^rel_[0-9a-f-]{36}$/);
      const edited = await upsertSemanticRelation(root, {
        id: first.id, source: tag('Music'), target: tag('Opera'), type: 'broader',
      });
      assert.equal(edited.id, first.id);
      assert.equal(edited.createdAt, first.createdAt);
      assert.ok(Date.parse(edited.updatedAt) >= Date.parse(first.updatedAt));
      assert.deepEqual((await readSemanticRelations(root)).map((relation) => relation.target), [tag('Opera'), tag('Theory')]);
      const raw = JSON.parse(await fsp.readFile(storePath(root), 'utf8'));
      assert.equal(raw.version, 2);
      assert.equal(raw.relations.length, 2);
      assert.equal('sourceTag' in raw.relations[0], false);
      await deleteSemanticRelation(root, first.id);
      await deleteSemanticRelation(root, 'missing');
      assert.deepEqual(await readSemanticRelations(root), [second]);
      await deleteSemanticRelation(root, second.id);
      assert.equal(existsSync(storePath(root)), false);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('reads v1 without writing and upgrades through the next locked mutation', async () => {
    const root = await tmpDir();
    try {
      const legacy = {
        id: 'rel_legacy', sourceTag: 'A', targetTag: 'B', type: 'related',
        createdAt: '2026-01-01', updatedAt: '2026-01-01',
      };
      const original = JSON.stringify({ version: 1, relations: [legacy] }, null, 2);
      await fsp.mkdir(path.dirname(storePath(root)), { recursive: true });
      await fsp.writeFile(storePath(root), original);
      assert.deepEqual((await readSemanticRelations(root))[0].source, tag('A'));
      assert.equal(await fsp.readFile(storePath(root), 'utf8'), original, 'read-only migration is in memory only');
      await upsertSemanticRelation(root, draft('C', 'D', 'references'));
      const upgraded = JSON.parse(await fsp.readFile(storePath(root), 'utf8'));
      assert.equal(upgraded.version, 2);
      assert.equal(upgraded.relations[0].id, 'rel_legacy');
      assert.deepEqual(upgraded.relations[0].source, tag('A'));
      assert.equal(upgraded.relations.length, 2);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects self-links and duplicate symmetric related statements', async () => {
    const root = await tmpDir();
    try {
      await assert.rejects(upsertSemanticRelation(root, draft('A', 'A', 'related')), /itself/);
      await upsertSemanticRelation(root, draft('A', 'B', 'related'));
      await assert.rejects(upsertSemanticRelation(root, draft('B', 'A', 'related')), /already exists/);
      const directedInverse = await upsertSemanticRelation(root, draft('B', 'A', 'depends-on'));
      assert.deepEqual(directedInverse.source, tag('B'));
      assert.deepEqual(directedInverse.target, tag('A'));
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('stores mixed file/directory endpoints relatively and relinks missing paths explicitly', async () => {
    const root = await tmpDir();
    const outside = await tmpDir();
    try {
      await fsp.mkdir(path.join(root, 'notes'));
      await fsp.mkdir(path.join(root, 'assets'));
      await fsp.writeFile(path.join(root, 'notes', 'a.txt'), 'A');
      await fsp.writeFile(path.join(outside, 'outside.txt'), 'outside');
      const linked = await upsertSemanticRelation(root, {
        source: tag('Research'), target: file('notes\\a.txt'), type: 'references',
      });
      assert.deepEqual(linked.target, file('notes/a.txt'));
      await upsertSemanticRelation(root, { source: file('notes/a.txt'), target: directory('assets'), type: 'related' });
      const raw = await fsp.readFile(storePath(root), 'utf8');
      assert.ok(!raw.includes(root), 'location-absolute paths never leak into the portable store');
      assert.deepEqual(await inspectSemanticRelationPaths(root, ['notes/a.txt', 'assets', 'missing.txt']), [
        { path: 'notes/a.txt', status: 'file' },
        { path: 'assets', status: 'directory' },
        { path: 'missing.txt', status: 'missing' },
      ]);
      assert.deepEqual(await inspectSemanticRelationPaths(root, ['notes/a.txt', '../bad', '/absolute']), [
        { path: 'notes/a.txt', status: 'file' },
        { path: '../bad', status: 'unknown' },
        { path: '/absolute', status: 'unknown' },
      ]);
      await fsp.rename(path.join(root, 'notes', 'a.txt'), path.join(root, 'notes', 'moved.txt'));
      assert.deepEqual(await inspectSemanticRelationPaths(root, ['notes/a.txt']), [{ path: 'notes/a.txt', status: 'missing' }]);
      assert.equal((await readSemanticRelations(root)).length, 2, 'rename never cascades a relationship delete');
      const editedWhileMissing = await upsertSemanticRelation(root, {
        ...linked, source: tag('Renamed research'), type: 'depends-on',
      });
      assert.deepEqual(editedWhileMissing.target, file('notes/a.txt'), 'an unchanged missing endpoint needs no realpath');
      assert.equal(editedWhileMissing.type, 'depends-on');
      const relinked = await upsertSemanticRelation(root, {
        ...editedWhileMissing, target: file('notes/moved.txt'),
      });
      assert.equal(relinked.id, linked.id);
      assert.deepEqual(relinked.target, file('notes/moved.txt'));
      await assert.rejects(upsertSemanticRelation(root, { source: tag('X'), target: file(path.join(outside, 'outside.txt')), type: 'related' }), /relative/);
      await assert.rejects(upsertSemanticRelation(root, { source: tag('X'), target: file('../outside.txt'), type: 'related' }), /parent/);
      await fsp.symlink(outside, path.join(root, 'linked-outside'), process.platform === 'win32' ? 'junction' : 'dir');
      assert.deepEqual(await inspectSemanticRelationPaths(root, ['linked-outside/outside.txt']), [
        { path: 'linked-outside/outside.txt', status: 'outside' },
      ]);
      await assert.rejects(
        upsertSemanticRelation(root, { source: tag('X'), target: file('linked-outside/outside.txt'), type: 'related' }),
        /outside this location/
      );
      await assert.rejects(upsertSemanticRelation(root, { source: tag('X'), target: file('assets'), type: 'related' }), /not a file/);
      await assert.rejects(upsertSemanticRelation(root, { source: tag('X'), target: directory('.'), type: 'related' }), /current/);
      await assert.rejects(upsertSemanticRelation(root, { source: tag('X'), target: file('.whale/wsd.json'), type: 'related' }), /metadata/);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it('reads an absent store as empty but surfaces corrupt data', async () => {
    const root = await tmpDir();
    try {
      assert.deepEqual(await readSemanticRelations(root), []);
      assert.equal(existsSync(storePath(root)), false);
      await fsp.mkdir(path.join(root, META_DIR));
      await fsp.writeFile(storePath(root), '{ "relations": ');
      await assert.rejects(readSemanticRelations(root), /Malformed semantic relationships/);
      await assert.rejects(deleteSemanticRelation(root, 'missing'), /Malformed semantic relationships/);
      await assert.rejects(upsertSemanticRelation(root, draft('A', 'B', 'references')), /Malformed semantic relationships/);
      assert.equal(await fsp.readFile(storePath(root), 'utf8'), '{ "relations": ');
      const siblings = await fsp.readdir(path.join(root, META_DIR));
      assert.deepEqual(siblings, [LOCATION_RELATIONS_FILE], 'a failed save never quarantines or replaces the recovery source');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('refuses writes and quarantine through a linked .whale directory', async () => {
    const root = await tmpDir();
    const elsewhere = await tmpDir();
    try {
      await fsp.mkdir(path.join(elsewhere, META_DIR));
      await fsp.symlink(path.join(elsewhere, META_DIR), path.join(root, META_DIR), process.platform === 'win32' ? 'junction' : 'dir');
      const foreignStore = path.join(elsewhere, META_DIR, LOCATION_RELATIONS_FILE);
      await fsp.writeFile(foreignStore, '{ corrupt');
      await assert.rejects(upsertSemanticRelation(root, draft('A', 'B', 'depends-on')), /symbolic link or junction/);
      assert.equal(await fsp.readFile(foreignStore, 'utf8'), '{ corrupt');
      assert.deepEqual(await fsp.readdir(path.join(elsewhere, META_DIR)), [LOCATION_RELATIONS_FILE]);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('fails closed when the metadata directory or relation file is a link', async (t) => {
    const root = await tmpDir();
    const elsewhere = await tmpDir();
    try {
      const valid = JSON.stringify({ version: 1, relations: [{
        id: 'foreign', sourceTag: 'private', targetTag: 'data', type: 'related',
        createdAt: '2026-01-01', updatedAt: '2026-01-01',
      }] });
      await fsp.mkdir(path.join(elsewhere, META_DIR));
      const foreignStore = path.join(elsewhere, META_DIR, LOCATION_RELATIONS_FILE);
      await fsp.writeFile(foreignStore, valid);
      await fsp.symlink(path.join(elsewhere, META_DIR), path.join(root, META_DIR), process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(readSemanticRelations(root), /symbolic link or junction/);
      await fsp.rm(path.join(root, META_DIR));
      await fsp.mkdir(path.join(root, META_DIR));
      if (!await tryFileSymlink(t, foreignStore, storePath(root))) {
        // Exercise the final path segment too. An EISDIR read must not pass.
        await fsp.symlink(path.dirname(foreignStore), storePath(root), 'junction');
      }
      await assert.rejects(readSemanticRelations(root), /symbolic link or junction/);
      assert.equal(await fsp.readFile(foreignStore, 'utf8'), valid);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('rejects duplicate ids and documents beyond the record budget', async () => {
    const root = await tmpDir();
    try {
      const saved = await upsertSemanticRelation(root, draft('A', 'B', 'related'));
      await fsp.writeFile(storePath(root), JSON.stringify({ version: 2, relations: [saved, { ...saved, target: tag('C') }] }));
      await assert.rejects(readSemanticRelations(root), /Malformed semantic relationships/);
      await assert.rejects(deleteSemanticRelation(root, saved.id), /Malformed semantic relationships/);
      assert.equal(JSON.parse(await fsp.readFile(storePath(root), 'utf8')).relations.length, 2);
      const relations = Array.from({ length: 10_001 }, (_, index) => ({
        id: `rel_${index}`, source: tag(`s${index}`), target: tag(`t${index}`), type: 'related',
        createdAt: '2026-01-01', updatedAt: '2026-01-01',
      }));
      await fsp.writeFile(storePath(root), JSON.stringify({ version: 2, relations }));
      await assert.rejects(readSemanticRelations(root), /Malformed semantic relationships/);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('atomically rejects an upsert whose pretty JSON would exceed the byte budget', async () => {
    const root = await tmpDir();
    try {
      const longSource = '"'.repeat(512);
      const longTarget = '\\'.repeat(512);
      const relations = Array.from({ length: 7554 }, (_, index) => ({
        id: `rel_${index}`, sourceTag: longSource, targetTag: longTarget, type: 'related',
        createdAt: '2026-01-01', updatedAt: '2026-01-01',
      }));
      const original = JSON.stringify({ version: 1, relations }, null, 2);
      assert.ok(Buffer.byteLength(original, 'utf8') <= 16 * 1024 * 1024);
      await fsp.mkdir(path.dirname(storePath(root)), { recursive: true });
      await fsp.writeFile(storePath(root), original);
      await assert.rejects(
        upsertSemanticRelation(root, draft(longSource, longTarget, 'references')),
        /would exceed 16777216 bytes/
      );
      assert.equal(await fsp.readFile(storePath(root), 'utf8'), original);
      const externalOversized = JSON.stringify({
        version: 1,
        relations: [...relations, { ...relations[0], id: 'external-overflow' }],
      }, null, 2);
      assert.ok(Buffer.byteLength(externalOversized, 'utf8') > 16 * 1024 * 1024);
      await fsp.writeFile(storePath(root), externalOversized);
      await assert.rejects(upsertSemanticRelation(root, draft('another', 'edit', 'related')), /store exceeds 16777216 bytes/);
      assert.equal(await fsp.readFile(storePath(root), 'utf8'), externalOversized);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('batch-deletes an explicit id set once and reports duplicates and missing ids', async () => {
    const root = await tmpDir();
    try {
      const first = await upsertSemanticRelation(root, draft('A', 'B', 'related'));
      const second = await upsertSemanticRelation(root, draft('C', 'D', 'references'));
      const third = await upsertSemanticRelation(root, draft('E', 'F', 'depends-on'));
      const result = await deleteSemanticRelations(root, [first.id, first.id, 'missing']);
      assert.deepEqual(result, { deletedIds: [first.id], missingIds: ['missing'] });
      assert.deepEqual((await readSemanticRelations(root)).map((relation) => relation.id), [second.id, third.id]);
      const before = await fsp.readFile(storePath(root), 'utf8');
      await assert.rejects(deleteSemanticRelations(root, [third.id, '']), /valid relationship ids/);
      await assert.rejects(deleteSemanticRelations(root, []), /valid relationship ids/);
      await assert.rejects(deleteSemanticRelations(root, ['x'.repeat(129)]), /valid relationship ids/);
      await assert.rejects(deleteSemanticRelations(root, Array.from({ length: 5001 }, (_, index) => `rel_${index}`)), /valid relationship ids/);
      assert.equal(await fsp.readFile(storePath(root), 'utf8'), before, 'invalid batches never rewrite the store');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('serializes batch deletion with an upsert so unrelated records survive', async () => {
    const root = await tmpDir();
    try {
      const first = await upsertSemanticRelation(root, draft('A', 'B', 'related'));
      const second = await upsertSemanticRelation(root, draft('C', 'D', 'references'));
      const [deleted] = await Promise.all([
        deleteSemanticRelations(root, [first.id]),
        upsertSemanticRelation(root, draft('E', 'F', 'depends-on')),
      ]);
      assert.deepEqual(deleted.deletedIds, [first.id]);
      const remaining = await readSemanticRelations(root);
      assert.equal(remaining.length, 2);
      assert.ok(remaining.some((relation) => relation.id === second.id));
      assert.ok(remaining.some((relation) => relation.source.kind === 'tag' && relation.source.tag === 'E'));
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('rechecks the real metadata path immediately before publishing a batch rewrite', async () => {
    const root = await tmpDir();
    const elsewhere = await tmpDir();
    try {
      const first = await upsertSemanticRelation(root, draft('A', 'B', 'related'));
      await upsertSemanticRelation(root, draft('C', 'D', 'references'));
      const original = await fsp.readFile(storePath(root), 'utf8');
      const foreignMeta = path.join(elsewhere, META_DIR);
      await fsp.mkdir(foreignMeta, { recursive: true });
      _setSemanticRelationsBeforePublishForTest(() => {
        _setSemanticRelationsBeforePublishForTest(null);
        renameSync(path.join(root, META_DIR), path.join(root, '.whale-original'));
        symlinkSync(foreignMeta, path.join(root, META_DIR), process.platform === 'win32' ? 'junction' : 'dir');
      });
      await assert.rejects(deleteSemanticRelations(root, [first.id]), /symbolic link or junction/);
      assert.equal(existsSync(path.join(foreignMeta, LOCATION_RELATIONS_FILE)), false, 'the foreign store is never published');
      assert.equal(await fsp.readFile(path.join(root, '.whale-original', LOCATION_RELATIONS_FILE), 'utf8'), original);
    } finally {
      _setSemanticRelationsBeforePublishForTest(null);
      await fsp.rm(path.join(root, META_DIR), { force: true });
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });
});
