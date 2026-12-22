import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHARE_MESSAGE_MAX_LENGTH,
  SHARE_MESSAGE_MAX_MENTIONS,
  SHARE_NAME_MAX_LENGTH,
  canDeleteShareMessage,
  createShareMessage,
  isShareMessageId,
  isValidShareFile,
  isValidMentionName,
  normalizeMentions,
  parseShareMessage,
  shareMessageProblem,
} from './share-messages';

const ID = 'm0000000-012345abcdef';
const AT = '2026-12-18T08:00:00.000Z';

describe('share messages: names', () => {
  it('accepts a plain account name', () => {
    assert.equal(isValidMentionName('alice'), true);
    assert.equal(isValidMentionName('Zhang San'), true);
    assert.equal(isValidMentionName('someone@example.com'), false, '@ is reserved for mentions');
  });

  it('refuses empty, padded, control, @ and overlong names', () => {
    for (const name of ['', ' bob', 'bob ', 'bob\nx', 'a@b']) {
      assert.equal(isValidMentionName(name), false, JSON.stringify(name));
    }
    assert.equal(isValidMentionName('a'.repeat(SHARE_NAME_MAX_LENGTH)), true);
    assert.equal(isValidMentionName('a'.repeat(SHARE_NAME_MAX_LENGTH + 1)), false);
  });
});

describe('share messages: mentions', () => {
  it('trims, drops duplicates case-insensitively and keeps the first spelling', () => {
    assert.deepEqual(normalizeMentions([' bob ', 'Alice', 'alice', 'carol']), ['bob', 'Alice', 'carol']);
  });

  it('is null for nothing, too many, or anything that is not a name', () => {
    assert.equal(normalizeMentions([]), null);
    assert.equal(normalizeMentions('bob'), null);
    assert.equal(normalizeMentions(['bob', 42]), null);
    assert.equal(normalizeMentions(['']), null);
    assert.equal(
      normalizeMentions(Array.from({ length: SHARE_MESSAGE_MAX_MENTIONS + 1 }, (_, i) => `u${i}`)),
      null
    );
  });
});

describe('share messages: files', () => {
  it('takes a relative path with backslash separators', () => {
    assert.equal(isValidShareFile('docs\\a.txt'), true);
    assert.equal(isValidShareFile('a.txt'), true);
  });

  it('refuses absolute, escaping, empty-segment and metadata paths', () => {
    for (const file of [
      'C:\\docs\\a.txt',
      '\\\\server\\docs\\a.txt',
      '\\docs\\a.txt',
      '/docs/a.txt',
      'docs\\a.txt\n',
      '..\\a.txt',
      'docs\\..\\a.txt',
      'docs\\\\a.txt',
      'docs\\',
      '.whale\\wsd.json',
      'sub\\.WHALE\\x',
      '',
    ]) {
      assert.equal(isValidShareFile(file), false, JSON.stringify(file));
    }
    assert.equal(isValidShareFile(42), false);
  });
});

describe('share messages: drafts', () => {
  const draft = { author: 'alice', mentions: ['bob'], text: '  ready  ', file: 'docs\\a.txt' };

  it('is valid as-is and stores a trimmed text', () => {
    assert.equal(shareMessageProblem(draft), null);
    assert.deepEqual(createShareMessage(draft, ID, AT), {
      schema: 'whaletag-share-message/1',
      id: ID,
      author: 'alice',
      mentions: ['bob'],
      text: 'ready',
      file: 'docs\\a.txt',
      createdAt: AT,
    });
  });

  it('leaves the file out of a general message', () => {
    const general = createShareMessage(
      { author: draft.author, mentions: draft.mentions, text: draft.text },
      ID,
      AT
    );
    assert.equal('file' in general, false);
  });

  it('names the first problem', () => {
    assert.equal(shareMessageProblem({ ...draft, author: 'a@b' }), 'author');
    assert.equal(shareMessageProblem({ ...draft, mentions: [] }), 'mentions');
    assert.equal(shareMessageProblem({ ...draft, mentions: ['alice'] }), 'mentions', 'addressing yourself only');
    assert.equal(shareMessageProblem({ ...draft, text: '   ' }), 'text');
    assert.equal(shareMessageProblem({ ...draft, text: 'x'.repeat(SHARE_MESSAGE_MAX_LENGTH + 1) }), 'text');
    assert.equal(shareMessageProblem({ ...draft, file: '..\\x' }), 'file');
    assert.equal(shareMessageProblem({ ...draft, text: 5 }), 'text');
  });

  it('drops the author from the mentions and refuses to create an invalid message', () => {
    const message = createShareMessage({ ...draft, mentions: ['alice', 'Bob'] }, ID, AT);
    assert.deepEqual(message.mentions, ['Bob']);
    assert.throws(() => createShareMessage({ ...draft, text: '' }, ID, AT), /Invalid message \(text\)/);
  });
});

describe('share messages: stored files', () => {
  it('round-trips a stored message without unknown fields', () => {
    const message = createShareMessage({ author: 'alice', mentions: ['bob'], text: 'hi' }, ID, AT);
    assert.deepEqual(parseShareMessage({ ...message, extra: 'ignored' }), message);
  });

  it('is null for anything that is not a sound message', () => {
    const message = createShareMessage({ author: 'alice', mentions: ['bob'], text: 'hi' }, ID, AT);
    for (const bad of [
      null,
      'text',
      [],
      { ...message, schema: 'something/else' },
      { ...message, id: '../x' },
      { ...message, id: 'M0000000-012345abcdef' },
      { ...message, createdAt: 'yesterday' },
      { ...message, author: '' },
      { ...message, mentions: [] },
      { ...message, mentions: ['alice'] },
      { ...message, text: ' ' },
      { ...message, file: 'C:\\x' },
    ]) {
      assert.equal(parseShareMessage(bad), null, JSON.stringify(bad));
    }
  });
});

describe('share messages: ids and deleting', () => {
  it('takes an id spelled like one and nothing that could be a path', () => {
    assert.equal(isShareMessageId(ID), true);
    assert.equal(isShareMessageId('m1-000000000000'), true);
    for (const bad of ['', 'x', '../wss', '..\\wss', 'M0000000-012345abcdef', `${ID}.json`, 7, null]) {
      assert.equal(isShareMessageId(bad), false, JSON.stringify(bad));
    }
  });

  it('lets the author and every recipient delete it from their own view', () => {
    const message = { author: 'Alice', mentions: ['bob', 'Carol'] };
    const member = { identity: 'alice', ownShare: false, canWrite: true };
    assert.equal(canDeleteShareMessage(message, member), true, 'the case of the name does not matter');
    assert.equal(canDeleteShareMessage(message, { ...member, identity: 'BOB' }), true);
    assert.equal(canDeleteShareMessage(message, { ...member, identity: 'carol' }), true);
    assert.equal(canDeleteShareMessage(message, { ...member, identity: 'dave' }), false);
    assert.equal(canDeleteShareMessage(message, { ...member, identity: null }), false);
    assert.equal(canDeleteShareMessage(message, { ...member, canWrite: false }), false);
  });

  it('does not let the sharing side delete a conversation it is not part of', () => {
    const owner = { identity: 'alice', ownShare: true, canWrite: true };
    assert.equal(canDeleteShareMessage({ author: 'bob', mentions: ['alice'] }, owner), true);
    assert.equal(canDeleteShareMessage({ author: 'bob', mentions: ['kim'] }, owner), false);
  });
});
