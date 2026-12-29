import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import { StrictMode } from 'react';
import type { ReceiptTempReview, ReceiptTempAction } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';
import en from '../../locales/en/common.json';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let Settings: typeof import('./ReceiptTempSettings').default;
let dispose: () => void;
let list: () => Promise<ReceiptTempReview[]>;
let change: (id: string, action: ReceiptTempAction) => Promise<void>;
let scans = 0;
const moves: [string, ReceiptTempAction][] = [];
const original: ReceiptTempReview = {
  name: '.whale-collection-' + 'e'.repeat(32) + '-119-' + 'a'.repeat(32) + '.tmp',
  size: 32 * 1024 * 1024 + 1, mtime: 1800100000000, token: 'opaque',
  isolated: false, state: 'unbound', actions: ['isolate'],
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
      listCollectionReceiptTemps: () => { scans++; return list(); },
      manageCollectionReceiptTemp: (token: string, action: ReceiptTempAction) => {
        moves.push([token, action]);
        return change(token, action);
      },
    },
  });
  ({ default: Settings } = await import('./ReceiptTempSettings'));
});

beforeEach(() => {
  scans = moves.length = 0;
  list = async () => [original];
  change = async () => undefined;
});
afterEach(() => rtl.cleanup());
after(() => { restore(); dispose(); });

function render() {
  const view = rtl.render(<StrictMode><Settings /></StrictMode>);
  const click = (id: string) => rtl.fireEvent.click(view.getByTestId('receipt-temp-' + id));
  const close = async () => {
    rtl.fireEvent.click(view.getByRole('button', { name: en.close }));
    await rtl.waitFor(() => assert.ok(view.queryByRole('dialog') === null));
  };
  assert.equal(scans, 0);
  click('open');
  return { view, click, close };
}

describe('receipt file maintenance', () => {
  const interrupted: ReceiptTempReview = {
    ...original, state: 'interrupted', isolated: true, actions: ['keepOriginal', 'keepIsolated'],
  };
  for (const action of ['keepOriginal', 'keepIsolated'] as const) {
    it('confirms the chosen location for an interrupted move: ' + action, async () => {
      const keepOriginal = action === 'keepOriginal';
      list = async () => [interrupted];
      const { view, click, close } = render();
      await view.findByText(en.receiptTempInterrupted);
      view.getByText(en.receiptTempInterruptedHint);
      assert.ok(!view.queryByText(en.receiptTempIsolated));
      assert.equal(view.getAllByTestId('receipt-temp-row').length, 1);
      for (const id of ['restore', 'isolate', 'trash']) assert.ok(!view.queryByTestId('receipt-temp-' + id));
      click(action);
      view.getByText(keepOriginal ? en.receiptTempKeepOriginalHint : en.receiptTempKeepIsolatedHint);
      click('cancel');
      assert.deepEqual(moves, []);
      click(action);
      list = async () => keepOriginal ? [original] : [{ ...original, isolated: true, actions: ['restore'] }];
      click('confirm');
      await view.findByText(keepOriginal ? en.receiptTempKeptOriginal : en.receiptTempKeptIsolated);
      assert.deepEqual(moves, [['opaque', action]]);
      assert.ok(!view.queryByText(en.receiptTempInterrupted));
      view.getByTestId(keepOriginal ? 'receipt-temp-isolate' : 'receipt-temp-restore');
      await close();
    });
  }

  it('requires a fresh choice after the interrupted pair changes', async () => {
    list = async () => [interrupted];
    change = async () => { throw new Error('changed /private/profile'); };
    const { view, click, close } = render();
    await view.findByText(en.receiptTempInterrupted);
    click('keepOriginal');
    click('confirm');
    await view.findByText(en.receiptTempActionFailed);
    assert.ok(!document.body.textContent?.includes('/private/profile'));
    assert.ok(!view.queryByTestId('receipt-temp-row'));
    list = async () => [{ ...original, state: 'unavailable', actions: [], token: undefined }];
    click('refresh');
    await view.findByText(en.receiptTempUnavailable);
    assert.ok(!view.queryByTestId('receipt-temp-keepIsolated'));
    assert.deepEqual(moves, [['opaque', 'keepOriginal']]);
    await close();
  });

  it('inspects only on demand and requires explicit single-item confirmation, including restore', async () => {
    const { view, click, close } = render();
    await view.findByText(original.name);
    assert.equal(scans, 1);
    view.getByText(en.receiptTempLarge);
    view.getByText(en.receiptTempUnbound);
    assert.ok(!view.queryByTestId('receipt-temp-trash'));
    click('isolate');
    view.getByText(en.receiptTempIsolateHint);
    click('cancel');
    assert.deepEqual(moves, []);
    click('isolate');
    let release!: () => void;
    change = () => new Promise<void>((resolve) => { release = resolve; });
    list = async () => [{ ...original, isolated: true, actions: ['restore'], token: 'next' }];
    const confirm = view.getByTestId('receipt-temp-confirm');
    rtl.fireEvent.click(confirm);
    rtl.fireEvent.click(confirm);
    assert.deepEqual(moves, [['opaque', 'isolate']]);
    assert.ok((view.getByRole('button', { name: en.close }) as HTMLButtonElement).disabled);
    await rtl.act(async () => release());
    await view.findByText(en.receiptTempIsolatedDone);
    assert.equal(scans, 2);
    view.getByText(en.receiptTempIsolated);
    assert.ok(!view.queryByTestId('receipt-temp-trash'));
    click('restore');
    list = async () => [original];
    change = async () => undefined;
    click('confirm');
    await view.findByText(en.receiptTempRestoredDone);
    assert.deepEqual(moves, [['opaque', 'isolate'], ['next', 'restore']]);
    await close();
  });

  it('never offers actions for protected items and pages large lists', async () => {
    list = async () => Array.from({ length: 11 }, (_, i) => ({
      ...original, size: 32 * 1024 * 1024, name: 'entry-' + i, token: undefined, actions: [],
      state: i === 0 ? 'active' : i === 1 ? 'invalid' : 'unavailable',
    }));
    const { view, close } = render();
    await view.findByText(en.receiptTempActive);
    assert.equal(view.getAllByTestId('receipt-temp-row').length, 10);
    assert.ok(!view.queryByText(en.receiptTempLarge));
    for (const id of ['isolate', 'restore', 'trash']) assert.ok(!view.queryByTestId('receipt-temp-' + id));
    rtl.fireEvent.click(view.getByRole('button', { name: en.receiptTempNext }));
    assert.equal(view.getAllByTestId('receipt-temp-row').length, 1);
    view.getByText('entry-10');
    await close();
  });

  it('does not reuse a stale token after a failed trash action or silently fall back to deletion', async () => {
    list = async () => [{ ...original, state: 'verified', isolated: true, actions: ['restore', 'trash'] }];
    change = async () => { throw new Error('changed /private/path'); };
    const { view, click, close } = render();
    await view.findByText(en.receiptTempVerified);
    click('trash');
    view.getByText(en.receiptTempTrashHint);
    click('confirm');
    await view.findByText(en.receiptTempActionFailed);
    assert.ok(!document.body.textContent?.includes('/private/path'));
    assert.ok(!view.queryByTestId('receipt-temp-trash'));
    assert.deepEqual(moves, [['opaque', 'trash']]);
    list = async () => { throw new Error('no lease'); };
    click('refresh');
    await view.findByText(en.receiptTempScanFailed);
    assert.ok(!view.queryByText(en.receiptTempEmpty));
    list = async () => [];
    click('refresh');
    await view.findByText(en.receiptTempEmpty);
    await close();
  });

  it('drops late results after closing and reopening a scan', async () => {
    let release!: (rows: ReceiptTempReview[]) => void;
    list = () => new Promise((resolve) => { release = resolve; });
    const { view, click, close } = render();
    await close();
    list = async () => [];
    click('open');
    await view.findByText(en.receiptTempEmpty);
    await rtl.act(async () => release([original]));
    assert.ok(!view.queryByText(original.name));
    assert.equal(scans, 2);
    await close();
  });
});
