import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fitListSpace } from './useListSpace';

const defaults = {
  columnWidths: { name: 240, size: 64, modified: 96 },
  hiddenColumns: [] as string[],
  thumbSize: 40,
  trayWidth: 300,
  showTray: true,
};

describe('fitListSpace', () => {
  it('fits the name and source before secondary columns and restores wide preferences', () => {
    // With the combined navigation sidebar taking the first 240 px.
    const small = fitListSpace(720 - 240, defaults);
    assert.equal(small.compact, true);
    assert.equal(small.columnWidths.name, 240);
    assert.deepEqual(small.hiddenColumns, ['size', 'modified']);
    const medium = fitListSpace(1024 - 240, defaults);
    assert.equal(medium.compact, false);
    assert.deepEqual(medium.hiddenColumns, ['modified']);
    assert.ok(medium.columnWidths.name >= 200);
    const wide = fitListSpace(1366 - 240, defaults);
    assert.equal(wide.columnWidths, defaults.columnWidths);
    assert.equal(wide.hiddenColumns, defaults.hiddenColumns);
    assert.deepEqual(defaults.hiddenColumns, []);
    assert.equal(defaults.columnWidths.name, 240);
  });

  it('keeps user-hidden columns hidden and uses available width after closing the tray', () => {
    const options = { ...defaults, hiddenColumns: ['size'] };
    assert.deepEqual(fitListSpace(480, options).hiddenColumns, ['size', 'modified']);
    assert.deepEqual(fitListSpace(784, { ...options, showTray: false }).hiddenColumns, ['size']);
    assert.equal(fitListSpace(784, { ...options, hiddenColumns: ['name'] }).columnWidths.name, 0);
    assert.deepEqual(fitListSpace(784, { ...defaults, showTray: false }).hiddenColumns, []);
  });

  it('fits a maximized tray and columns at every supported workspace width', () => {
    const options = {
      ...defaults, trayWidth: 600,
      columnWidths: { name: 600, size: 128, modified: 200 },
    };
    for (const width of [480, 599, 600, 601, 784, 930, 1126, 1450, 1920]) {
      const { compact, maxTrayWidth, hiddenColumns, columnWidths } = fitListSpace(width, options);
      const listWidth = width - (compact ? 0 : maxTrayWidth);
      const fixed = Object.entries(columnWidths).reduce(
        (sum, [key, px]) => sum + (hiddenColumns.includes(key) ? 0 : px), 0
      );
      assert.ok(listWidth >= 340);
      assert.ok(columnWidths.name >= 160);
      assert.ok(fixed + 114 + 16 <= listWidth);
    }
  });
});
