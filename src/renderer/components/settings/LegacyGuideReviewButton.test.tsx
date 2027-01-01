import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import type { LegacyGuideReview } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';
import en from '../../locales/en/common.json';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let Review: typeof import('./LegacyGuideReviewButton').default;
let dispose: () => void;
let rows: LegacyGuideReview[] = [];
let answer: 'cancelled' | 'cleaned' | 'changed' = 'cancelled';
let scans = 0;
const calls: string[] = [];
const pair = {
  source: '/Sample/Getting started/Welcome.md', target: '/Sample/Welcome.md',
  sourceMeta: { tags: ['New York'], description: 'Keep this description' },
  bytes: 240, modified: Date.now(),
};

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  const { initReactI18next } = await import('react-i18next');
  const { default: i18next } = await import('i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false },
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      listLegacyGuides: async () => { scans++; return rows; },
      confirmLegacyGuide: async (token: string) => {
        calls.push(token);
        rows = answer === 'cleaned' ? [] : [{ ...pair, token: 'fresh' }];
        return answer;
      },
    },
  });
  ({ default: Review } = await import('./LegacyGuideReviewButton'));
});
afterEach(() => {
  rtl.cleanup();
  calls.length = 0;
  scans = 0;
  rows = [];
});
after(() => { restore(); dispose(); });

async function open() {
  const view = rtl.render(<Review disabled={false} />);
  assert.equal(scans, 0);
  rtl.fireEvent.click(view.getByTestId('tutorial-review-guides'));
  await view.findByRole('dialog');
  return view;
}

async function close() {
  rtl.fireEvent.click(rtl.screen.getByRole('button', { name: en.close }));
  await rtl.waitFor(() => assert.ok(rtl.screen.queryByRole('dialog') === null));
}

describe('manual old guide review', () => {
  it('shows the two paths, tags and description and sends only the current token', async () => {
    rows = [{ ...pair, token: 'one-use' }];
    answer = 'cancelled';
    const view = await open();
    assert.ok(await view.findByText(pair.source));
    assert.ok(view.getByText(pair.target));
    assert.ok(view.getByText('New York'));
    assert.ok(view.getByText('Keep this description'));
    assert.ok(view.getByText(en.guideReviewCopy));
    rtl.fireEvent.click(view.getByTestId('guide-review-confirm'));
    assert.ok(await view.findByText(en.guideReviewCancelled));
    assert.deepEqual(calls, ['one-use']);
    answer = 'cleaned';
    rtl.fireEvent.click(view.getByTestId('guide-review-confirm'));
    assert.ok(await view.findByText(en.guideReviewDone));
    assert.deepEqual(calls, ['one-use', 'fresh']);
    assert.ok(view.queryByTestId('guide-review-confirm') === null);
    await close();
  });

  it('shows both conflicting tag sets but no destructive control', async () => {
    rows = [{ ...pair, reason: 'conflict', targetMeta: { tags: ['user edit'] } }];
    const view = await open();
    assert.ok(await view.findByText(en.guideReviewConflict));
    assert.ok(view.getByText('New York'));
    assert.ok(view.getByText('user edit'));
    assert.ok(view.queryByTestId('guide-review-confirm') === null);
    assert.deepEqual(calls, []);
    await close();
  });

  it('explains the empty list and allows a fresh read after a stale confirmation', async () => {
    const view = await open();
    assert.ok(await view.findByText(en.guideReviewEmpty));
    rows = [{ ...pair, token: 'stale' }];
    rtl.fireEvent.click(view.getByRole('button', { name: en.refresh }));
    answer = 'changed';
    rtl.fireEvent.click(await view.findByTestId('guide-review-confirm'));
    assert.ok(await view.findByText(en.guideReviewChanged));
    assert.equal(scans, 3);
    await close();
  });
});
