import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  SHARE_MESSAGE_SCHEMA,
  type ShareParticipant,
  type ShareMessage,
  type ShareMessagesView,
} from '../../shared/share-messages';
import {
  completeMention,
  fileInsideShare,
  fileInShare,
  groupMessagesByFile,
  insertMention,
  isForReader,
  mentionCandidates,
  mentionQueryAt,
  readMentions,
  splitMessageText,
  splitMessages,
  staysInsideShare,
  userChipName,
  userChipOf,
} from './share-mentions';

const people = [
  { name: 'Alice', role: 'owner' } as const,
  { name: 'bob', role: 'member' } as const,
  { name: 'Carol', role: 'member' } as const,
];

function message(
  id: string,
  author: string,
  mentions: string[],
  text: string
): ShareMessage {
  return { schema: SHARE_MESSAGE_SCHEMA, id, author, mentions, text, createdAt: '2026-12-18T08:00:00.000Z' };
}

describe('share-mentions', () => {
  describe('user chips', () => {
    const share: ShareParticipant[] = [
      { name: 'alice', role: 'owner' },
      { name: 'bob', role: 'member' },
    ];

    it('drags an account as its @name', () => {
      assert.equal(userChipOf('whale_lisi'), '@whale_lisi');
    });

    it('names the account of a dragged chip, and nothing else', () => {
      assert.equal(userChipName({ tag: '@alice', mention: 'alice' }, share), 'alice');
      assert.equal(userChipName({ tag: '@dave', mention: 'dave' }, share), null);
      assert.equal(userChipName({ tag: 'today', functionality: 'today' }, share), null);
      assert.equal(userChipName({ tag: '@alice' }, share), null);
      assert.equal(userChipName(null, share), null);
      assert.equal(userChipName('text', share), null);
    });
  });

  it('reads @names in any spelling, in the spelling the share knows', () => {
    assert.deepEqual(readMentions('@alice and @CAROL, look', people), {
      mentions: ['Alice', 'Carol'],
      unknown: [],
    });
  });

  it('never reads an e-mail address as a mention', () => {
    assert.deepEqual(readMentions('mail bob@example.com', people), {
      mentions: [],
      unknown: [],
    });
  });

  it('lists a @name that is nobody in the share as typed, without its punctuation', () => {
    assert.deepEqual(readMentions('@dave, @dave. @alice', people), {
      mentions: ['Alice'],
      unknown: ['dave'],
    });
    assert.deepEqual(readMentions('a lone @ and @,', people), { mentions: [], unknown: [] });
  });

  it('reads an @name behind CJK text or wide punctuation, without the bracket that closes it', () => {
    const team = [{ name: '张三', role: 'member' } as const, ...people];
    assert.deepEqual(readMentions('请@张三 看一下', team), { mentions: ['张三'], unknown: [] });
    assert.deepEqual(readMentions('（@张三）', team), { mentions: ['张三'], unknown: [] });
    assert.deepEqual(readMentions('（@张三）看一下', team), { mentions: ['张三'], unknown: [] });
    assert.deepEqual(readMentions('「@alice」和@bob', team), { mentions: ['Alice', 'bob'], unknown: [] });
    assert.deepEqual(readMentions('@张三，请 @bob 看一眼', team), { mentions: ['张三', 'bob'], unknown: [] });
    assert.deepEqual(readMentions('@alice，请看', team), { mentions: ['Alice'], unknown: [] });
    assert.deepEqual(readMentions('@carol”', people), { mentions: ['Carol'], unknown: [] });
    assert.deepEqual(readMentions('@carol)', people), { mentions: ['Carol'], unknown: [] });
    assert.deepEqual(readMentions('（@李四，谢谢）', team), { mentions: [], unknown: ['李四'] });
    // An e-mail address stays one, and another `@` — or the full-width `＠` — is still no boundary.
    assert.deepEqual(readMentions('联系bob@example.com', team), { mentions: [], unknown: [] });
    assert.deepEqual(readMentions('@@张三', team), { mentions: [], unknown: [] });
    assert.deepEqual(readMentions('＠@张三', team), { mentions: [], unknown: [] });
  });

  it('offers the list behind CJK text and wide punctuation', () => {
    assert.deepEqual(mentionQueryAt('请@张', 3), { at: 1, typed: '张', caret: 3 });
    assert.deepEqual(mentionQueryAt('（@al', 4), { at: 1, typed: 'al', caret: 4 });
    // A character of two code units is one character (U+20000, a rare Han character).
    assert.deepEqual(mentionQueryAt('𠀀@al', 5), { at: 2, typed: 'al', caret: 5 });
    assert.equal(mentionQueryAt('联系a@l', 5), null);
    assert.equal(mentionQueryAt('＠@al', 4), null);
  });

  it('inserts @name at the caret, separated from the word before it, and leaves the caret after it', () => {
    assert.deepEqual(insertMention('hey', 'Alice', 3), { text: 'hey @Alice ', caret: 11 });
    assert.deepEqual(insertMention('hey ', 'Alice', 4), { text: 'hey @Alice ', caret: 11 });
    assert.deepEqual(insertMention('hey', 'Alice', 0), { text: '@Alice hey', caret: 7 });
    assert.deepEqual(insertMention('hey', 'Alice', 99), { text: 'hey @Alice ', caret: 11 });
    // A wide bracket before the caret: the name goes right behind it.
    assert.deepEqual(insertMention('给（', '张三', 2), { text: '给（@张三 ', caret: 6 });
    // A space or a mark behind the caret separates by itself: no second space.
    assert.deepEqual(insertMention('hey there', 'Alice', 3), { text: 'hey @Alice there', caret: 10 });
    assert.deepEqual(insertMention('hey ', 'Alice', 3), { text: 'hey @Alice ', caret: 10 });
    assert.deepEqual(insertMention('hey, there', 'Alice', 3), { text: 'hey @Alice, there', caret: 10 });
  });

  it('finds the mention being typed at the start of the text or behind a space, up to the caret', () => {
    assert.deepEqual(mentionQueryAt('@', 1), { at: 0, typed: '', caret: 1 });
    assert.deepEqual(mentionQueryAt('hey @Al', 7), { at: 4, typed: 'Al', caret: 7 });
    assert.deepEqual(mentionQueryAt('hey @al ice', 7), { at: 4, typed: 'al', caret: 7 });
    // The caret behind the word: nothing is being typed any more.
    assert.equal(mentionQueryAt('hey @al ice', 8), null);
    assert.equal(mentionQueryAt('hey @al ice', 9), null);
    assert.equal(mentionQueryAt('hey @al ', 9), null);
  });

  it('offers nobody for an @ inside a word or an e-mail address, or with the caret before it', () => {
    assert.equal(mentionQueryAt('a@l', 3), null);
    assert.equal(mentionQueryAt('me@a.com', 9), null);
    assert.equal(mentionQueryAt('hey @', 3), null);
    assert.equal(mentionQueryAt('plain', 5), null);
    assert.equal(mentionQueryAt('hey @@al', 7), null);
  });

  it('offers the other accounts whose name has what was typed, those beginning with it first', () => {
    const many = [
      ...people,
      { name: 'whale_alice', role: 'member' } as const,
      { name: 'alan', role: 'member' } as const,
    ];
    const names = (text: string, caret: number, identity: string | null = 'bob'): string[] =>
      mentionCandidates(mentionQueryAt(text, caret)!, many, identity).map((p) => p.name);
    assert.deepEqual(names('@', 1), ['alan', 'Alice', 'Carol', 'whale_alice']);
    assert.deepEqual(names('hey @al', 7), ['alan', 'Alice', 'whale_alice']);
    assert.deepEqual(names('@ALI', 4), ['Alice', 'whale_alice']);
    assert.deepEqual(names('@bo', 3), []);
    // Without an account of one's own, everybody is offered.
    assert.deepEqual(names('@bo', 3, null), ['bob']);
    assert.deepEqual(names('@z', 2), []);
  });

  it('offers eight accounts at most', () => {
    const crowd = Array.from({ length: 12 }, (_, i) => ({ name: `user${i}`, role: 'member' } as const));
    assert.equal(mentionCandidates(mentionQueryAt('@u', 2)!, crowd, null).length, 8);
  });

  it('completes the mention being typed, with a space behind it unless one follows', () => {
    assert.deepEqual(completeMention('@al', mentionQueryAt('@al', 3)!, 'Alice'), {
      text: '@Alice ',
      caret: 7,
    });
    assert.deepEqual(completeMention('hey @al, look', mentionQueryAt('hey @al, look', 7)!, 'Alice'), {
      text: 'hey @Alice, look',
      caret: 10,
    });
    assert.deepEqual(completeMention('for @AL and me', mentionQueryAt('for @AL and me', 7)!, 'Alice'), {
      text: 'for @Alice and me',
      caret: 10,
    });
  });

  it('completes a mention the caret stands inside, taking the rest of the name with it', () => {
    // The caret behind the beginning of an existing @word: the rest of it is not left behind.
    assert.deepEqual(completeMention('@alice', mentionQueryAt('@alice', 3)!, 'Alice'), {
      text: '@Alice ',
      caret: 7,
    });
    assert.deepEqual(
      completeMention('hey @alice, look', mentionQueryAt('hey @alice, look', 7)!, 'Alice'),
      { text: 'hey @Alice, look', caret: 10 }
    );
    // In a script written without spaces what follows may be the next word: only the tail of the name goes.
    assert.deepEqual(completeMention('请@张三看一下', mentionQueryAt('请@张三看一下', 4)!, '张三'), {
      text: '请@张三 看一下',
      caret: 5,
    });
    assert.deepEqual(completeMention('请@张三看一下', mentionQueryAt('请@张三看一下', 3)!, '张三'), {
      text: '请@张三 看一下',
      caret: 5,
    });
    assert.deepEqual(completeMention('（@张三）看一下', mentionQueryAt('（@张三）看一下', 4)!, '张三'), {
      text: '（@张三）看一下',
      caret: 4,
    });
    assert.deepEqual(completeMention('请@张，请看', mentionQueryAt('请@张，请看', 3)!, '张三'), {
      text: '请@张三，请看',
      caret: 4,
    });
    // Another account chosen for the beginning of a word: the whole word gives way to it.
    assert.deepEqual(completeMention('ask @carol', mentionQueryAt('ask @carol', 6)!, 'Cedric'), {
      text: 'ask @Cedric ',
      caret: 12,
    });
  });

  it('splits a message so that a name behind wide punctuation is set apart up to its closing bracket', () => {
    const team = [{ name: '张三', role: 'member' } as const, ...people];
    assert.deepEqual(splitMessageText('（@张三）看一下', team), [
      { text: '（', mention: null },
      { text: '@张三', mention: '张三' },
      { text: '）看一下', mention: null },
    ]);
  });

  it('splits a message so that only real @names are set apart', () => {
    assert.deepEqual(splitMessageText('@alice: ask @dave about bob@example.com, then @Carol.', people), [
      { text: '@alice', mention: 'Alice' },
      { text: ': ask @dave about bob@example.com, then ', mention: null },
      { text: '@Carol', mention: 'Carol' },
      { text: '.', mention: null },
    ]);
    assert.deepEqual(splitMessageText('no names here', people), [
      { text: 'no names here', mention: null },
    ]);
  });

  it('takes a message for the reader when it addresses everybody or them by name, never their own', () => {
    assert.equal(isForReader(message('a', 'alice', ['bob'], 'for you'), 'bob'), true);
    assert.equal(isForReader(message('a', 'alice', ['carol'], 'for you'), 'bob'), false);
    assert.equal(isForReader(message('a', 'alice', ['carol'], 'for you'), 'BOB'), false);
    assert.equal(isForReader(message('a', 'alice', [], 'to all'), 'bob'), true);
    assert.equal(isForReader(message('a', 'bob', ['alice'], 'mine'), 'bob'), false);
  });

  it('divides the messages into the unread, the read and the sent tab', () => {
    const forBob = message('1', 'alice', ['bob'], 'first');
    const read = message('2', 'carol', ['bob'], 'second');
    const forCarol = message('3', 'alice', ['carol'], 'third');
    const toAll = message('4', 'carol', [], 'fourth');
    const own = message('5', 'bob', ['alice'], 'fifth');
    const ownToAll = message('6', 'Bob', [], 'sixth');
    const ownToSelf = message('7', 'bob', ['bob'], 'a note to myself');
    const data: ShareMessagesView = {
      messages: [ownToSelf, ownToAll, own, toAll, forCarol, read, forBob],
      participants: people,
      identity: 'bob',
      identityLocked: true,
      canWrite: true,
      readIds: ['2'],
    };
    // What this account wrote is on the sent tab whatever its case and
    // whoever it names — even this account itself — and nowhere else.
    assert.deepEqual(splitMessages(data), {
      unread: [toAll, forBob],
      read: [read],
      sent: [ownToSelf, ownToAll, own],
    });
    // Seen as alice: the note bob meant only for himself is none of hers,
    // his two others and carol's are for her to read, and her own two — to
    // bob and to carol — are hers to look over.
    assert.deepEqual(splitMessages({ ...data, identity: 'Alice' }), {
      unread: [ownToAll, own, toAll],
      read: [],
      sent: [forCarol, forBob],
    });
    assert.deepEqual(splitMessages({ ...data, identity: null }), {
      unread: [],
      read: [],
      sent: [],
    });
  });

  it('groups the messages under their file, as many as there are about it, and those about none apart', () => {
    const about = (id: string, file: string | undefined): ShareMessage => ({
      ...message(id, 'Alice', ['bob'], `note ${id}`),
      ...(file === undefined ? {} : { file }),
    });
    const a1 = about('m-1', 'docs\\a.txt');
    const none1 = about('m-2', undefined);
    const b1 = about('m-3', 'b.txt');
    const a2 = about('m-4', 'docs\\a.txt');
    const none2 = about('m-5', undefined);
    assert.deepEqual(groupMessagesByFile([a1, none1, b1, a2, none2]), [
      { file: 'docs\\a.txt', messages: [a1, a2] },
      { file: undefined, messages: [none1, none2] },
      { file: 'b.txt', messages: [b1] },
    ]);
    assert.deepEqual(groupMessagesByFile([]), []);
  });

  it('joins a file of a share onto the share root', () => {
    assert.equal(fileInShare('C:\\Team', 'docs\\a.txt'), 'C:\\Team\\docs\\a.txt');
    assert.equal(fileInShare('\\\\OFFICE\\Docs\\', 'a.txt'), '\\\\OFFICE\\Docs\\a.txt');
  });

  it('lets a message file act only on a path that stays inside the shared folder', () => {
    const root = 'C:\\Team\\Docs';
    assert.equal(staysInsideShare(root, fileInShare(root, 'docs\\plan.txt')), true);
    assert.equal(staysInsideShare(root, root), true);
    // Case and separators follow the shared rule.
    assert.equal(staysInsideShare(root, 'c:\\team\\docs/plan.txt'), true);
    // A look-alike folder is another folder.
    assert.equal(staysInsideShare(root, 'C:\\Team\\Docs 2\\plan.txt'), false);
    assert.equal(staysInsideShare(root, 'C:\\Team\\plan.txt'), false);
    // What the message file says goes nowhere: `..` climbs out, a second
    // drive letter is a file that was stored as an absolute path.
    assert.equal(staysInsideShare(root, fileInShare(root, '..\\..\\Secret\\plan.txt')), false);
    assert.equal(staysInsideShare(root, fileInShare(root, 'D:\\elsewhere\\plan.txt')), false);
    // A share opened over the network is checked the same way.
    assert.equal(staysInsideShare('\\\\OFFICE\\Docs', '\\\\OFFICE\\Docs\\a.txt'), true);
    assert.equal(staysInsideShare('\\\\OFFICE\\Docs', '\\\\OFFICE\\Docs\\..\\private'), false);
  });

  it('hands out the path of a message file only when it stays inside the shared folder', () => {
    const root = 'C:\\Team\\Docs';
    assert.equal(fileInsideShare(root, 'docs\\plan.txt'), 'C:\\Team\\Docs\\docs\\plan.txt');
    assert.equal(fileInsideShare(root, '..\\Secret\\plan.txt'), null);
    assert.equal(fileInsideShare(root, 'D:\\elsewhere\\plan.txt'), null);
  });
});
