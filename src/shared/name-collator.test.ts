import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compareNames } from './name-collator';

const SAMPLES = [
  'a.txt',
  'A.TXT',
  'b',
  'B.md',
  'résumé.pdf',
  'resume.pdf',
  'zebra',
  'Ábc',
  'ábc',
  'z',
  'Z',
  '10.md',
  '9.md',
  '照片.jpg',
  '写真.jpg',
  'emoji-😀.png',
  '',
];

describe('compareNames', () => {
  it('gives exactly the result of localeCompare with sensitivity base', () => {
    for (const a of SAMPLES) {
      for (const b of SAMPLES) {
        assert.equal(
          compareNames(a, b),
          a.localeCompare(b, undefined, { sensitivity: 'base' }),
          `${JSON.stringify(a)} vs ${JSON.stringify(b)}`
        );
      }
    }
  });

  it('is case-insensitive, and like the old call also ignores accents', () => {
    assert.equal(compareNames('a.txt', 'A.TXT'), 0);
    // `sensitivity: 'base'` compares base letters only: é and e are one
    // letter. That is what the previous per-call form returned as well — the
    // first test pins the equality pair by pair.
    assert.equal(compareNames('résumé.pdf', 'resume.pdf'), 0);
    assert.notEqual(compareNames('abc', 'abd'), 0);
  });

  it('sorts a names array the same way the per-call form did', () => {
    const shuffled = [...SAMPLES].reverse();
    const viaCollator = [...shuffled].sort(compareNames);
    const viaLocaleCompare = [...shuffled].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );
    assert.deepEqual(viaCollator, viaLocaleCompare);
  });
});
