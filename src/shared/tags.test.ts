import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { extractTags, stripTagsFromName } from './tags';

describe('tags extractTags / stripTagsFromName', () => {
  it('extracts space-separated tags from [brackets]', () => {
    assert.deepEqual(extractTags('report[work 2026].pdf'), ['work', '2026']);
    assert.deepEqual(extractTags('plain.pdf'), []);
  });

  it('keeps a geo tag whose value contains a comma in one piece', () => {
    // Regression: tags used to be split on /[,\s]+/, which fractured
    // `geo:lat,lng` into two junk tags.
    assert.deepEqual(extractTags('photo[work geo:39.9042,116.4074].jpg'), [
      'work',
      'geo:39.9042,116.4074',
    ]);
  });

  it('stripTagsFromName keeps the extension', () => {
    assert.equal(stripTagsFromName('report[work 2026].pdf'), 'report.pdf');
  });
});
