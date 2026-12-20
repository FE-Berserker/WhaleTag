import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';
import { MATRIX_TAG_LIMIT } from './model';
import {
  buildCloudWords,
  buildMatrix,
  filterWords,
  matrixAxisLabels,
  useTagCloudData,
  type CloudWord,
  type CloudWordsSource,
  type TagCloudDataSource,
} from './cloudData';

type TestingLibrary = typeof import('@testing-library/react');
let renderHook: TestingLibrary['renderHook'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, cleanup } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts && 'count' in opts ? `${key}:${String(opts.count)}` : key) as unknown as TFunction;

const entries = [
  { path: 'a.txt' },
  { path: 'b.txt' },
  { path: 'c.txt' },
  { path: 'd.txt' },
  { path: 'e.txt' },
];
const tagsByName = new Map<string, string[]>([
  ['a.txt', ['design', 'draft', 'not-started']],
  ['b.txt', ['design', 'draft', '5star']],
  ['c.txt', ['design']],
  ['d.txt', ['geo:31.2,121.4']],
]);
const src = (over: Partial<CloudWordsSource> = {}): CloudWordsSource => ({
  entries,
  tagsByName,
  tagColors: { design: '#112233' },
  groups: [],
  shown: ['rating'],
  maxWords: 100,
  fallbackColor: '#7e9cd8',
  t,
  ...over,
});

describe('buildCloudWords', () => {
  it('makes one word per distinct tag, a file counted once, the most frequent first, sized by the square root', () => {
    const words = buildCloudWords(src());
    assert.deepEqual(
      words.map((w) => [w.rawTag, w.count, w.name]),
      [
        ['design', 3, 'design'],
        ['draft', 2, 'draft'],
        ['5star', 1, 'ratingStars:5'],
      ]
    );
    assert.equal(words[0].value, Math.sqrt(3));
    assert.equal(words[1].value, Math.sqrt(2));
    assert.equal(words[2].value, 1);
  });

  it('leaves out the tags of the categories not shown, and names the shown smart tags as the chips do', () => {
    const hidden = buildCloudWords(src());
    assert.deepEqual(hidden.map((w) => w.rawTag), ['design', 'draft', '5star']);

    const words = buildCloudWords(src({ shown: ['rating', 'workflow', 'geo'] }));
    assert.deepEqual(words.map((w) => w.rawTag).sort(), ['5star', 'design', 'draft', 'geo:31.2,121.4', 'not-started']);
    const byTag = new Map(words.map((w) => [w.rawTag, w.name]));
    assert.equal(byTag.get('geo:31.2,121.4'), 'tagCloudGeoLabel');
    assert.notEqual(byTag.get('not-started'), 'not-started');
  });

  it('keeps at most maxWords words, counted after the category filter', () => {
    assert.equal(buildCloudWords(src({ maxWords: 2 })).length, 2);
    assert.equal(buildCloudWords(src({ maxWords: 2, shown: ['rating', 'workflow', 'geo'] })).length, 2);
    assert.equal(buildCloudWords(src({ maxWords: 0 })).length, 3);
  });

  it('colors a word with the color of its tag and otherwise with the fallback', () => {
    const words = buildCloudWords(src());
    assert.equal(words.find((w) => w.rawTag === 'design')?.color, '#112233');
    assert.equal(words.find((w) => w.rawTag === 'draft')?.color, '#7e9cd8');
  });

  it('counts a tag once per file even when the file lists it twice, and skips blank tags', () => {
    const words = buildCloudWords(
      src({
        entries: [{ path: 'x.txt' }, { path: 'y.txt' }],
        tagsByName: new Map([
          ['x.txt', [' design', 'design', '', '   ']],
          ['y.txt', ['rust']],
        ]),
      })
    );
    assert.deepEqual(
      words.map((w) => [w.rawTag, w.count]),
      [
        ['design', 1],
        ['rust', 1],
      ]
    );
  });
});

describe('buildMatrix', () => {
  it('is square and symmetric, the diagonal holding each tag’s own file count', () => {
    const matrix = buildMatrix({ entries, tagsByName, shown: ['rating'] });
    assert.deepEqual(matrix.tags, ['design', 'draft', '5star']);
    assert.deepEqual(matrix.matrix, [
      [3, 2, 1],
      [2, 2, 1],
      [1, 1, 1],
    ]);
    assert.equal(matrix.totalFiles, 3);
  });

  it('orders tags of equal frequency by name and leaves out the categories not shown', () => {
    const matrix = buildMatrix({
      entries: [{ path: 'x.txt' }],
      tagsByName: new Map([['x.txt', ['rust', 'amber', 'not-started', 'geo:1,2']]]),
      shown: ['workflow'],
    });
    assert.deepEqual(matrix.tags, ['amber', 'not-started', 'rust']);
    assert.equal(matrix.matrix.length, 3);
    assert.ok(matrix.matrix.every((row) => row.length === 3));
  });

  it('caps both axes at the matrix tag limit', () => {
    const tags = Array.from({ length: MATRIX_TAG_LIMIT + 5 }, (_, i) => `t${String(i).padStart(2, '0')}`);
    const matrix = buildMatrix({
      entries: [{ path: 'x.txt' }],
      tagsByName: new Map([['x.txt', tags]]),
      shown: ['rating'],
    });
    assert.equal(matrix.tags.length, MATRIX_TAG_LIMIT);
    assert.equal(matrix.matrix.length, MATRIX_TAG_LIMIT);
  });
});

describe('matrixAxisLabels', () => {
  it('labels an axis with the same display form the cloud words use', () => {
    assert.deepEqual(matrixAxisLabels(['design', 'geo:1,2', '5star'], t), [
      'design',
      'tagCloudGeoLabel',
      'ratingStars:5',
    ]);
  });
});

describe('filterWords', () => {
  const words: CloudWord[] = [
    { name: 'Design', value: 2, count: 4, rawTag: 'design', color: '#112233' },
    { name: 'rust', value: 1, count: 1, rawTag: 'rust', color: '#112233' },
  ];

  it('returns the same array when the search is blank', () => {
    assert.equal(filterWords(words, ''), words);
    assert.equal(filterWords(words, '   '), words);
  });

  it('matches the display label, case-insensitively, with the needle trimmed', () => {
    assert.deepEqual(filterWords(words, '  SIG '), [words[0]]);
    assert.deepEqual(filterWords(words, 'Rust'), [words[1]]);
    assert.deepEqual(filterWords(words, 'nothing'), []);
  });
});

describe('useTagCloudData', () => {
  // One source for every render of a test: what the hook reads stays the same object.
  const base = src();
  const dataSrc = (over: Partial<TagCloudDataSource> = {}): TagCloudDataSource => ({ ...base, search: '', ...over });

  it('hands over the words, the matrix, its labels and the filtered words', async () => {
    const { result } = renderHook((props: TagCloudDataSource) => useTagCloudData(props), {
      initialProps: dataSrc(),
    });
    assert.deepEqual(
      result.current.words.map((w) => w.rawTag),
      ['design', 'draft', '5star']
    );
    assert.deepEqual(result.current.matrixData.tags, ['design', 'draft', '5star']);
    assert.deepEqual(result.current.matrixLabels, ['design', 'draft', 'ratingStars:5']);
    assert.equal(result.current.filteredWords, result.current.words);
  });

  it('narrows the filtered words with the search and keeps the rest while what they read is unchanged', async () => {
    const { result, rerender } = renderHook((props: TagCloudDataSource) => useTagCloudData(props), {
      initialProps: dataSrc(),
    });
    const first = result.current;
    rerender(dataSrc({ search: 'sig' }));
    assert.deepEqual(result.current.filteredWords.map((w) => w.rawTag), ['design']);
    assert.equal(result.current.words, first.words);
    assert.equal(result.current.matrixData, first.matrixData);
    assert.equal(result.current.matrixLabels, first.matrixLabels);
    rerender(dataSrc({ search: '' }));
    assert.equal(result.current.filteredWords, first.filteredWords);
  });

  it('draws the words of a category once it is shown, and the matrix follows', async () => {
    const { result, rerender } = renderHook((props: TagCloudDataSource) => useTagCloudData(props), {
      initialProps: dataSrc(),
    });
    rerender(dataSrc({ shown: ['rating', 'geo'] }));
    assert.ok(result.current.words.some((w) => w.rawTag === 'geo:31.2,121.4'));
    assert.ok(result.current.matrixData.tags.includes('geo:31.2,121.4'));
  });
});
