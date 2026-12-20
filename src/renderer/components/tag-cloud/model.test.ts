import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FALLBACK_COLOR_DARK,
  FALLBACK_COLOR_LIGHT,
  JUMP_LIST_SIZE,
  MATRIX_TAG_LIMIT,
  MAX_WORDS_DEFAULT_INDEX,
  MAX_WORDS_HARD_CAP,
  MAX_WORDS_OPTIONS,
  PREFS_KEY_PREFIX,
  SHAPE_LABEL,
  SHAPES,
} from './model';

describe('tag-cloud model', () => {
  it('lists the shapes echarts-wordcloud draws, each with a label key', () => {
    assert.deepEqual([...SHAPES], ['circle', 'square', 'diamond', 'triangle', 'pentagon', 'star']);
    assert.deepEqual(Object.keys(SHAPE_LABEL).sort(), [...SHAPES].sort());
    for (const shape of SHAPES) assert.match(SHAPE_LABEL[shape], /^tagCloudShape/);
  });

  it('steps the max-words slider through rising options that end at the hard cap', () => {
    assert.deepEqual([...MAX_WORDS_OPTIONS], [100, 200, 300, 500, 1000]);
    assert.equal(MAX_WORDS_HARD_CAP, 1000);
    assert.equal(MAX_WORDS_OPTIONS[MAX_WORDS_OPTIONS.length - 1], MAX_WORDS_HARD_CAP);
    assert.equal(MAX_WORDS_OPTIONS[MAX_WORDS_DEFAULT_INDEX], 300);
  });

  it('keeps the fallback colors and the sizes the toolbar and the matrix rely on', () => {
    assert.equal(FALLBACK_COLOR_LIGHT, '#7e9cd8');
    assert.equal(FALLBACK_COLOR_DARK, '#a8c0e8');
    assert.equal(JUMP_LIST_SIZE, 50);
    assert.equal(MATRIX_TAG_LIMIT, 40);
    assert.equal(PREFS_KEY_PREFIX, 'whale.tagCloud.');
  });
});
