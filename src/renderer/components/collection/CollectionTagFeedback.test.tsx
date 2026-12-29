import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import { StrictMode, type ComponentProps } from 'react';
import type { CollectionReview, CollectionReviewSnapshot } from '../../../shared/ipc-types';
import en from '../../locales/en/common.json';

let dispose: () => void;
let rtl: typeof import('@testing-library/react');
let Feedback: typeof import('./CollectionTagFeedback').default;
type Props = ComponentProps<typeof Feedback>;

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  const { initReactI18next } = await import('react-i18next');
  const { default: i18next } = await import('i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false },
  });
  ({ default: Feedback } = await import('./CollectionTagFeedback'));
});
afterEach(() => rtl.cleanup());
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  dispose();
});

const [a, b, c, d, e] = ['A', 'B', 'C', 'D', 'E'].map((dir) => '/photos/' + dir + '/same.jpg');
function snapshot(filePath: string, ...tags: string[]): CollectionReviewSnapshot {
  return { filePath, size: 100, mtime: 200, isDir: false, identity: 'a'.repeat(64), tags };
}

function legacy(paths: string[]): Props {
  return {
    report: { saved: 0, failures: [], indexErrors: [], uncertain: paths },
    legacyPaths: paths, restored: true, busy: false,
  };
}

function open(props: Props) {
  const panel = (next: Props) => <StrictMode><Feedback {...next} /></StrictMode>;
  const view = rtl.render(panel(props));
  const row = (filePath: string) => rtl.within(
    view.getByTitle(filePath).closest<HTMLElement>('[data-testid="collection-tag-pending"]')!
  );
  const close = () => {
    rtl.fireEvent.click(view.getByRole('button', { name: en.close }));
    assert.ok(view.queryByRole('dialog') === null);
  };
  return {
    view, row, close, show: () => rtl.fireEvent.click(view.getByTestId('collection-tag-details')),
    update: (next: Props) => view.rerender(panel(next)),
  };
}

describe('legacy collection review details', () => {
  it('reads only visible legacy paths, matches namesakes by full path and keeps retries limited to explicit failures', async () => {
    const reads: string[][] = [];
    const buttonCalls: string[] = [];
    const longTag = '长'.repeat(400);
    const { view, row, show, close } = open({
      ...legacy([a, b]), legacyPaths: [a, b, d, e],
      report: {
        saved: 1, failures: [{ filePath: d, error: 'busy' }], indexErrors: [{ filePath: e, error: 'pending' }],
        uncertain: [a, b, c],
      },
      onReadLegacy: async (paths) => { reads.push(paths); return [snapshot(b), snapshot(a, 'actual', longTag)]; },
      onConfirmLegacy: async () => assert.fail('Viewing details cannot acknowledge a review'),
      onRetry: () => assert.fail('Reading tags must not retry an edit'),
      onRefresh: () => buttonCalls.push('refresh'), onDismiss: () => assert.fail('No bulk dismissal'),
    });
    assert.deepEqual(reads, []);
    assert.ok(view.queryByTestId('collection-tag-dismiss') === null);
    rtl.fireEvent.click(view.getByTestId('collection-tag-refresh'));
    assert.deepEqual(buttonCalls, ['refresh']);
    show();
    await row(a).findByText('actual');
    assert.deepEqual(reads, [[a, b]]);
    assert.ok(row(a).getByText(longTag));
    assert.ok(row(b).getByText(en.noTagsYet));
    assert.ok(row(b).queryByText('actual') === null);
    assert.ok(view.getByText(en.collectionLegacyExplanation));
    assert.equal(view.getAllByTestId('collection-retry-one').length, 1);
    assert.ok(row(c).queryByTestId('collection-legacy-confirm') === null);
    assert.ok(row(e).queryByTestId('collection-legacy-confirm') === null);
    close();
  });

  it('submits one complete snapshot once, refreshes only the changed item, and waits for another explicit confirmation', async () => {
    const reads: string[][] = [];
    const confirmed: CollectionReviewSnapshot[] = [];
    let release!: (accepted: boolean) => void;
    const stale = snapshot(a, 'original');
    const fresh = { ...snapshot(a, 'changed'), identity: 'b'.repeat(64), size: 101 };
    const props: Props = {
      ...legacy([a, b]),
      onReadLegacy: async (paths) => {
        reads.push(paths);
        return paths.map((name) => name === b ? snapshot(b) : reads.length === 1 ? stale : fresh);
      },
      onConfirmLegacy: async (item) => {
        confirmed.push(item);
        return confirmed.length === 1 ? new Promise((done) => { release = done; }) : true;
      },
    };
    const { view, row, show, update } = open(props);
    show();
    const confirm = await row(a).findByTestId('collection-legacy-confirm');
    rtl.fireEvent.click(confirm);
    rtl.fireEvent.click(confirm);
    assert.deepEqual(confirmed, [stale]);
    assert.ok((row(b).getByTestId('collection-legacy-confirm') as HTMLButtonElement).disabled);
    await rtl.act(async () => release(false));
    assert.deepEqual(reads, [[a, b], [a]]);
    assert.ok(row(a).getByText(en.collectionLegacyRecheck));
    assert.ok(row(a).getByText('changed'));
    assert.ok(row(a).queryByText('original') === null);
    assert.deepEqual(confirmed, [stale]);
    await rtl.act(async () => { rtl.fireEvent.click(row(a).getByTestId('collection-legacy-confirm')); });
    assert.deepEqual(confirmed, [stale, fresh]);
    update({ ...props, ...legacy([b]) });
    await row(b).findByText(en.noTagsYet);
    assert.ok(view.queryByTitle(a) === null);
    assert.ok(view.getByRole('dialog'));
    update({ ...props, ...legacy([]) });
    assert.ok(view.queryByRole('dialog') === null);
  });

  it('keeps missing, conflicting, duplicate and absent replies non-actionable until a successful reread', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const reads: string[][] = [];
    const { view, row, show, close } = open({
      ...legacy([a, b, c, d, e]),
      onReadLegacy: async (paths) => {
        reads.push(paths);
        if (reads.length === 1) return [
          { filePath: a, error: 'missing' }, { filePath: b, error: 'conflict' },
          snapshot(c, 'ambiguous'), snapshot(c, 'wrong'), { ...snapshot(d), identity: 'bad' },
        ];
        if (reads.length === 2) throw new Error('offline');
        return [snapshot(a, 'found')];
      },
      onConfirmLegacy: async () => assert.fail(),
    });
    show();
    await row(a).findByText(en.collectionLegacyMissing);
    assert.ok(row(b).getByText(en.collectionTagOwnership));
    assert.equal(view.getAllByText(en.collectionLegacyUnavailable).length, 3);
    assert.equal(view.queryAllByTestId('collection-legacy-confirm').length, 0);
    const reread = () => rtl.fireEvent.click(row(a).getByTestId('collection-legacy-reread'));
    await rtl.act(async () => { reread(); });
    assert.ok(row(a).getByText(en.collectionLegacyUnavailable));
    assert.equal(warn.mock.callCount(), 1);
    await rtl.act(async () => { reread(); });
    assert.deepEqual(reads.slice(1), [[a], [a]]);
    assert.ok(row(a).getByText('found'));
    assert.equal(view.getAllByTestId('collection-legacy-confirm').length, 1);
    close();
  });

  it('allows a read-only user to remove one local reminder only after a second confirmation', async () => {
    const forgotten: string[] = [];
    const { view, row, show, close } = open({
      ...legacy([a, b]), onForgetLegacy: (path) => forgotten.push(path),
      onDismiss: () => assert.fail('whole-batch dismissal cannot replace review'),
    });
    assert.ok(view.queryByTestId('collection-tag-dismiss') === null);
    assert.ok(view.queryByTestId('collection-tag-refresh') === null);
    show();
    await row(b).findByText(en.collectionLegacyUnavailable);
    assert.ok(row(b).queryByTestId('collection-legacy-confirm') === null);
    assert.ok(row(b).queryByTestId('collection-legacy-reread') === null);
    rtl.fireEvent.click(row(b).getByTestId('collection-legacy-forget'));
    assert.ok(row(b).getByText(en.collectionLegacyForgetHint));
    rtl.fireEvent.click(row(b).getByText(en.cancel));
    assert.deepEqual(forgotten, []);
    rtl.fireEvent.click(row(b).getByTestId('collection-legacy-forget'));
    assert.ok(row(a).queryByTestId('collection-legacy-forget-confirm') === null);
    rtl.fireEvent.click(row(b).getByTestId('collection-legacy-forget-confirm'));
    assert.deepEqual(forgotten, [b]);
    close();
  });

  it('bounds reads to the current page and drops responses after paging or losing permission', async () => {
    const names = Array.from({ length: 21 }, (_, i) => '/photos/' + i + '/same.jpg');
    const reads: string[][] = [];
    let finish!: (results: CollectionReview[]) => void;
    const props: Props = {
      ...legacy(names),
      onConfirmLegacy: async () => assert.fail(),
      onReadLegacy: async (paths) => {
        reads.push(paths);
        if (reads.length === 1) return new Promise((resolve) => { finish = resolve; });
        return paths.map((path) => snapshot(path, 'latest'));
      },
    };
    const { view, show, update, close } = open(props);
    show();
    await rtl.waitFor(() => assert.equal(reads.length, 1));
    assert.deepEqual(reads[0], names.slice(0, 20));
    rtl.fireEvent.click(view.getByRole('button', { name: en.next }));
    await view.findByText('latest');
    assert.deepEqual(reads[1], [names[20]]);
    await rtl.act(async () => finish(names.map((path) => snapshot(path, 'late'))));
    assert.ok(view.queryByText('late') === null);
    update({ ...props, onReadLegacy: undefined, onConfirmLegacy: undefined });
    await view.findByText(en.collectionLegacyUnavailable);
    assert.ok(view.queryByText('latest') === null);
    assert.ok(view.queryByTestId('collection-legacy-confirm') === null);
    close();
  });
});
