/**
 * `buildChartOption`: the empty option without data, the per-chart-type series
 * fields, the HTML-escaping tooltip formatter and the sunburst centre summary.
 */
import globalJsdom from 'global-jsdom';

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import type { EChartsFolderVizNode, FolderVizType } from '../../domain/folderviz';
import type { FolderVizChartParam } from './chart-option';

type ChartOptionModule = typeof import('./chart-option');
type FormatModule = typeof import('-/services/format');

let buildChartOption: ChartOptionModule['buildChartOption'];
let formatSize: FormatModule['formatSize'];
let truncate: FormatModule['truncate'];
let cleanupDom: (() => void) | undefined;

const t = ((key: string) => key) as unknown as TFunction;
const TEXT_PRIMARY = '#111111';
const TEXT_SECONDARY = '#666666';

const root: EChartsFolderVizNode = {
  name: 'root',
  value: 3000,
  path: '/root',
  isDirectory: true,
  fileCount: 3,
  children: [
    { name: 'Docs', value: 2000, path: '/root/Docs', isDirectory: true, fileCount: 1 },
    { name: 'a.jpg', value: 1000, path: '/root/a.jpg', isDirectory: false },
  ],
};

interface BuiltOption {
  tooltip: { trigger: string; formatter: (p: FolderVizChartParam) => string };
  // The series shape differs per chart type; the tests read named fields.
  series: Array<Record<string, any>>;
  graphic?: Array<{ style: { text: string; fill: string } }>;
}

function build(
  echartsData: EChartsFolderVizNode | null,
  vizType: FolderVizType = 'tree',
  maxDepth = 3
): BuiltOption {
  return buildChartOption({
    echartsData,
    vizType,
    maxDepth,
    t,
    textPrimary: TEXT_PRIMARY,
    textSecondary: TEXT_SECONDARY,
  }) as BuiltOption;
}

before(async () => {
  cleanupDom = globalJsdom();
  // `format.ts` loads the renderer i18n at import time: load it once the DOM
  // exists, like every other renderer module.
  ({ formatSize, truncate } = await import('-/services/format'));
  ({ buildChartOption } = await import('./chart-option'));
});

after(() => cleanupDom?.());

describe('buildChartOption', () => {
  it('yields the empty option when there is no series data', () => {
    assert.deepEqual(build(null), {});
  });

  it('builds an orthogonal tree that starts at the configured depth', () => {
    const option = build(root, 'tree', 4);
    assert.equal(option.series.length, 1);
    assert.equal(option.series[0].type, 'tree');
    assert.equal(option.series[0].layout, 'orthogonal');
    assert.equal(option.series[0].orient, 'LR');
    assert.equal(option.series[0].initialTreeDepth, 4);
    assert.equal(option.series[0].data[0], root, 'the series data is passed through');
    assert.equal(option.series[0].label.rotate, 0, 'labels stay upright');
    assert.equal(option.series[0].label.position, 'right');
    assert.equal(option.series[0].label.color, TEXT_PRIMARY);
    assert.equal(option.series[0].emphasis.focus, 'descendant');
  });

  it('leaves the radial layout label rotation and position to ECharts', () => {
    const option = build(root, 'radial');
    assert.equal(option.series[0].layout, 'radial');
    assert.equal(option.series[0].label.rotate, undefined);
    assert.equal(option.series[0].label.position, undefined);
    assert.equal(option.series[0].leaves.label.rotate, undefined);
  });

  it('feeds treemap and sunburst with the root children only', () => {
    const treemap = build(root, 'treemap');
    assert.equal(treemap.series[0].type, 'treemap');
    assert.equal(treemap.series[0].data, root.children);
    assert.equal(treemap.series[0].breadcrumb.show, false);
    assert.equal(treemap.series[0].emphasis.focus, 'ancestor');
    assert.equal(treemap.series[0].label.formatter({ name: 'a'.repeat(20) }), `${'a'.repeat(15)}…`);

    const sunburst = build(root, 'sunburst');
    assert.equal(sunburst.series[0].type, 'sunburst');
    assert.equal(sunburst.series[0].data, root.children);
    assert.deepEqual(sunburst.series[0].radius, ['15%', '90%']);
    assert.equal(sunburst.series[0].minAngle, 5);
    assert.equal(sunburst.series[0].label.rotate, 'radial');
  });

  it('summarises the root in the sunburst centre', () => {
    const sunburst = build(root, 'sunburst');
    assert.ok(sunburst.graphic);
    assert.deepEqual(
      sunburst.graphic.map((g) => [g.style.text, g.style.fill]),
      [
        ['root', TEXT_PRIMARY],
        [formatSize(3000), TEXT_SECONDARY],
        [`3 ${t('files')}`, TEXT_SECONDARY],
      ]
    );
    const long = build({ ...root, name: 'n'.repeat(30) }, 'sunburst');
    assert.equal(long.graphic?.[0].style.text, truncate('n'.repeat(30), 24));
  });

  describe('tooltip formatter', () => {
    it('escapes the name and reports the size', () => {
      const { formatter } = build(root).tooltip;
      assert.equal(
        formatter({ name: '<img src=x onerror=alert(1)>', value: 2048 }),
        `&lt;img src=x onerror=alert(1)&gt;<br/>size: ${formatSize(2048)}`
      );
      assert.equal(formatSize(2048), '2.0 KB');
    });

    it('adds the file count only for folders that contain files', () => {
      const { formatter } = build(root).tooltip;
      assert.equal(formatter({ name: 'Docs', value: 2000, data: { ...root, fileCount: 3 } }), 'Docs<br/>size: 2.0 KB<br/>files: 3');
      assert.equal(
        formatter({ name: 'a.jpg', value: 1000, data: { name: 'a.jpg', value: 1000, path: '/root/a.jpg', isDirectory: false } }),
        'a.jpg<br/>size: 1000 B'
      );
    });

    it('tolerates a missing value', () => {
      const { formatter } = build(root).tooltip;
      assert.equal(formatter({ name: 'x' }), 'x<br/>size: ');
    });

    it('is configured as an item tooltip on every chart type', () => {
      for (const vizType of ['tree', 'radial', 'treemap', 'sunburst'] as const) {
        assert.equal(build(root, vizType).tooltip.trigger, 'item', vizType);
      }
    });
  });
});
