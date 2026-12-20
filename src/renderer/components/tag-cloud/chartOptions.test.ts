import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';
import type { Theme } from '@mui/material/styles';
import type { TagCooccurrenceMatrix } from '../../domain/tagcloud';
import { buildCloudOption, buildMatrixOption } from './chartOptions';
import type { CloudWord } from './cloudData';
import type { MatrixCellParam, TagCloudWordParam } from './model';

const t = ((key: string, opts?: Record<string, unknown>) => `${key}:${String(opts?.count)}`) as unknown as TFunction;
const theme = {
  palette: {
    background: { paper: '#paper' },
    primary: { light: '#light', main: '#main', dark: '#dark' },
  },
} as unknown as Theme;

const word = (rawTag: string, color = '#7e9cd8'): CloudWord => ({
  name: rawTag.toUpperCase(),
  value: 1,
  count: 1,
  rawTag,
  color,
});

describe('buildCloudOption', () => {
  const words = [word('design', '#112233'), word('draft')];
  const option = buildCloudOption({
    words,
    shape: 'star',
    sizeRange: [20, 50],
    layoutAnimation: false,
    activeTag: 'draft',
    fallbackColor: '#7e9cd8',
    t,
  });
  const series = option.series[0];

  it('lays the words out as a wordCloud in the chosen shape and size band', () => {
    assert.equal(series.type, 'wordCloud');
    assert.equal(series.shape, 'star');
    assert.deepEqual(series.sizeRange, [20, 50]);
    assert.equal(series.layoutAnimation, false);
    assert.deepEqual(series.rotationRange, [0, 0]);
    assert.equal(series.data, words);
  });

  it('escapes the word in the tooltip and shows its file count', () => {
    const formatter = option.tooltip.formatter;
    assert.equal(formatter({ name: '<b>&', data: { count: 4 } } as TagCloudWordParam), '&lt;b&gt;&amp;<br/>tagCloudCount:4');
    assert.equal(formatter({ name: 'plain' } as TagCloudWordParam), 'plain<br/>tagCloudCount:0');
  });

  it('draws the active tag white, a colored word in its color and the rest in the fallback', () => {
    const color = series.textStyle.color;
    assert.equal(color({ data: { rawTag: 'draft' } } as TagCloudWordParam), '#ffffff');
    assert.equal(color({ data: { rawTag: 'design', color: '#112233' } } as TagCloudWordParam), '#112233');
    assert.equal(color({ data: { rawTag: 'other' } } as TagCloudWordParam), '#7e9cd8');
  });
});

describe('buildMatrixOption', () => {
  const matrixData: TagCooccurrenceMatrix = {
    tags: ['design', 'draft', 'rust'],
    matrix: [
      [3, 2, 0],
      [2, 2, 1],
      [0, 1, 1],
    ],
    totalFiles: 3,
  };
  const matrixLabels = ['Design', 'Draft', 'Rust'];
  const option = buildMatrixOption({ matrixData, matrixLabels, theme, t });

  it('lays a cell for every pair of axis tags, the axes carrying the labels', () => {
    assert.equal(option.series[0].type, 'heatmap');
    assert.equal(option.series[0].data.length, 9);
    assert.ok(option.series[0].data.some(([i, j, n]) => i === 1 && j === 2 && n === 1));
    assert.deepEqual(option.xAxis.data, matrixLabels);
    assert.deepEqual(option.yAxis.data, matrixLabels);
  });

  it('scales the color from zero to the largest count, through the theme', () => {
    assert.equal(option.visualMap.min, 0);
    assert.equal(option.visualMap.max, 3);
    assert.deepEqual(option.visualMap.inRange.color, ['#paper', '#light', '#main', '#dark']);
    const empty = buildMatrixOption({ matrixData: { tags: ['a'], matrix: [[0]], totalFiles: 0 }, matrixLabels: ['a'], theme, t });
    assert.equal(empty.visualMap.max, 1);
  });

  it('names one tag with its count on the diagonal and both tags with theirs elsewhere', () => {
    const formatter = option.tooltip.formatter;
    assert.equal(formatter({ data: [0, 0, 3] } as MatrixCellParam), 'Design<br/>tagCloudCount:3');
    assert.equal(formatter({ data: [0, 1, 2] } as MatrixCellParam), 'Design + Draft<br/>tagCloudCooccurrenceCount:2');
  });

  it('escapes a tag named like markup, on the diagonal and elsewhere', () => {
    const { tooltip } = buildMatrixOption({
      matrixData: { tags: ['<x>', 'Draft'], matrix: [[3, 2], [2, 1]], totalFiles: 3 },
      matrixLabels: ['<x>', 'Draft'],
      theme,
      t,
    });
    const formatter = tooltip.formatter;
    assert.equal(formatter({ data: [0, 0, 3] } as MatrixCellParam), '&lt;x&gt;<br/>tagCloudCount:3');
    assert.equal(formatter({ data: [0, 1, 2] } as MatrixCellParam), '&lt;x&gt; + Draft<br/>tagCloudCooccurrenceCount:2');
  });

  it('renders nothing for a datum that is not a cell', () => {
    const formatter = option.tooltip.formatter;
    assert.equal(formatter({} as unknown as MatrixCellParam), '');
    assert.equal(formatter({ data: [0, 1] } as unknown as MatrixCellParam), '');
  });
});
