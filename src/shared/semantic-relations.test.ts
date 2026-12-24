import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSemanticRelation,
  normalizeSemanticRelationDocument,
  normalizeSemanticRelationDraft,
  sameSemanticRelation,
} from './semantic-relations';

const tag = (tag: string) => ({ kind: 'tag', tag }) as const;
const file = (path: string) => ({ kind: 'file', path }) as const;

describe('semantic relation contracts', () => {
  it('normalizes tags and accepts every supported type', () => {
    for (const type of ['related', 'broader', 'part-of', 'depends-on', 'references'] as const) {
      assert.deepEqual(normalizeSemanticRelationDraft({ source: tag(' A '), target: tag(' B '), type }), {
        source: tag('A'), target: tag('B'), type,
      });
    }
  });

  it('normalizes safe relative paths and rejects absolute, parent, and metadata paths', () => {
    assert.deepEqual(
      normalizeSemanticRelationDraft({ source: file(' folder\\notes.txt '), target: tag('B'), type: 'references' }).source,
      file('folder/notes.txt')
    );
    for (const path of ['/etc/passwd', 'C:\\outside.txt', '../outside.txt', 'folder/./notes', '.whale/wsd.json', 'folder/.WHALE/x']) {
      assert.throws(() => normalizeSemanticRelationDraft({ source: file(path), target: tag('B'), type: 'related' }), /Relationship paths|Whale metadata/);
    }
  });

  it('rejects self-links, empty tags, and unknown predicates', () => {
    assert.throws(() => normalizeSemanticRelationDraft({ source: tag('A'), target: tag(' A '), type: 'related' }), /itself/);
    assert.throws(() => normalizeSemanticRelationDraft({ source: file('A.txt'), target: file('a.TXT'), type: 'related' }, true), /itself/);
    assert.throws(() => normalizeSemanticRelationDraft({ source: tag(' '), target: tag('B'), type: 'related' }), /1–512/);
    assert.throws(() => normalizeSemanticRelationDraft({ source: tag('A'), target: tag('B'), type: 'invented' as 'related' }), /Unknown/);
  });

  it('deduplicates only exact directed statements or symmetric related inverses', () => {
    const base = { source: tag('A'), target: tag('B'), type: 'related' as const };
    assert.equal(sameSemanticRelation(base, { source: tag('B'), target: tag('A'), type: 'related' }), true);
    assert.equal(sameSemanticRelation({ ...base, type: 'depends-on' }, { source: tag('B'), target: tag('A'), type: 'depends-on' }), false);
    assert.equal(sameSemanticRelation(base, { source: tag('A'), target: tag('B'), type: 'broader' }), false);
  });

  it('upgrades v1 tag documents in memory and preserves identity and timestamps', () => {
    const legacy = {
      id: 'rel_1', sourceTag: 'A', targetTag: 'B', type: 'references',
      createdAt: '2026-12-24T00:00:00.000Z', updatedAt: '2026-12-24T00:00:00.000Z',
    };
    const document = normalizeSemanticRelationDocument({ version: 1, relations: [legacy] });
    assert.equal(document?.version, 2);
    assert.deepEqual(document?.relations[0], {
      id: legacy.id, source: tag('A'), target: tag('B'), type: 'references',
      createdAt: legacy.createdAt, updatedAt: legacy.updatedAt,
    });
    assert.equal(isSemanticRelation(legacy), false, 'legacy records are accepted only through document migration');
    assert.equal(isSemanticRelation(document?.relations[0]), true);
  });

  it('rejects duplicate ids, malformed endpoints, and unknown versions', () => {
    const relation = {
      id: 'rel_1', source: tag('A'), target: tag('B'), type: 'references',
      createdAt: '2026-12-24T00:00:00.000Z', updatedAt: '2026-12-24T00:00:00.000Z',
    };
    assert.equal(normalizeSemanticRelationDocument({ version: 2, relations: [relation, relation] }), null);
    assert.equal(normalizeSemanticRelationDocument({ version: 1, relations: [{ ...relation, id: 'x'.repeat(129), sourceTag: 'A', targetTag: 'B' }] }), null);
    assert.equal(normalizeSemanticRelationDocument({ version: 3, relations: [relation] }), null);
    assert.equal(normalizeSemanticRelationDocument({ version: 2, relations: [{ ...relation, updatedAt: '' }] }), null);
  });
});
