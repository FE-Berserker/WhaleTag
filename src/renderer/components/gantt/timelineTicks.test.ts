/**
 * Co-located tests for the tick slice extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): day and week tick markers, the collapse to month
 * markers, and the year rollover of the monthly loop. The pointer → day
 * conversion (`dayKeyFromClientX`) is covered by `GanttView.test.tsx`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { PX_PER_DAY, type GanttScale } from '../../domain/gantt';
import { buildTicks } from './timelineTicks';

function scale(zoom: GanttScale['zoom'], startKey: string, totalDays: number): GanttScale {
  return { zoom, startKey, endKey: startKey, totalDays, widthPx: totalDays * PX_PER_DAY[zoom] };
}

describe('buildTicks', () => {
  it('lays out one day tick per day with the day number as label', () => {
    const ticks = buildTicks(scale('day', '2030-01-01', 15), 'day');
    assert.equal(ticks.length, 15);
    assert.deepEqual(ticks[0], { key: '2030-01-01', offsetPx: 0, label: '01' });
    assert.deepEqual(ticks[14], {
      key: '2030-01-15',
      offsetPx: 14 * PX_PER_DAY.day,
      label: '15',
    });
    assert.deepEqual(
      ticks.map((t) => t.offsetPx),
      ticks.map((_, i) => i * PX_PER_DAY.day)
    );
  });

  it('keeps every seventh day at week zoom, labelled month-day', () => {
    const ticks = buildTicks(scale('week', '2030-01-01', 15), 'week');
    assert.deepEqual(
      ticks.map((t) => [t.key, t.label, t.offsetPx]),
      [
        ['2030-01-01', '01-01', 0],
        ['2030-01-08', '01-08', 7 * PX_PER_DAY.week],
        ['2030-01-15', '01-15', 14 * PX_PER_DAY.week],
      ]
    );
  });

  it('crosses month and year boundaries in day keys', () => {
    const ticks = buildTicks(scale('day', '2030-02-27', 4), 'day');
    assert.deepEqual(
      ticks.map((t) => t.key),
      ['2030-02-27', '2030-02-28', '2030-03-01', '2030-03-02']
    );
    const leap = buildTicks(scale('day', '2032-02-27', 4), 'day');
    assert.deepEqual(
      leap.map((t) => t.key),
      ['2032-02-27', '2032-02-28', '2032-02-29', '2032-03-01']
    );
  });

  it('collapses to month markers at month zoom', () => {
    const ticks = buildTicks(scale('month', '2030-01-15', 86), 'month');
    assert.deepEqual(
      ticks.map((t) => [t.key, t.label]),
      [
        ['2030-01-01', '2030-01'],
        ['2030-02-01', '2030-02'],
        ['2030-03-01', '2030-03'],
        ['2030-04-01', '2030-04'],
      ]
    );
    // Offsets count days from the scale start (the marker before it is
    // negative, i.e. scrolled out to the left).
    assert.deepEqual(
      ticks.map((t) => t.offsetPx / PX_PER_DAY.month),
      [-14, 17, 45, 76]
    );
  });

  it('collapses to month markers when the range exceeds two years, whatever the zoom', () => {
    const ticks = buildTicks(scale('day', '2030-01-01', 800), 'day');
    assert.ok(ticks.length > 20 && ticks.length < 30, `expected monthly markers, got ${ticks.length}`);
    assert.equal(ticks[0].key, '2030-01-01');
    assert.equal(ticks.at(-1)?.key, '2032-03-01');
    assert.ok(ticks.every((t) => /^\d{4}-\d{2}$/.test(t.label)));
    assert.ok(ticks.every((t) => t.offsetPx % PX_PER_DAY.day === 0));
  });

  it('yields no ticks for an empty scale', () => {
    assert.deepEqual(buildTicks(scale('day', '2030-01-01', 0), 'day'), []);
    assert.deepEqual(buildTicks(scale('month', '2030-01-01', 0), 'month'), []);
  });
});
