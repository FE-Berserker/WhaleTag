import assert from 'node:assert/strict';
import { it } from 'node:test';
import { echarts } from './echarts-setup';

it('keeps the Lines series with the affected default tooltip out of the ECharts 5 registry', () => {
  // The node runner stubs the separate word-cloud plugin. Check the actual
  // chart registry after the app has registered its built-in series. hasClass
  // only checks the main type, so it cannot distinguish different series.
  const registry = echarts.ComponentModel;
  assert.ok('getClass' in registry && typeof registry.getClass === 'function');
  assert.ok(registry.getClass('series', 'graph'), 'the app registration must have run');
  assert.ok(!registry.getClass('series', 'lines'), 'see GHSA-fgmj-fm8m-jvvx');
});
