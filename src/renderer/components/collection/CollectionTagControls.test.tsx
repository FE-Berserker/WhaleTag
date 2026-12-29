import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import globalJsdom from 'global-jsdom';
import type { DirEntry, IndexEntry } from '../../../shared/ipc-types';
import { resolveInputTag } from '../../../shared/smart-tags';
import { createModuleInjector } from '../../test-support/module-cache';
import en from '../../locales/en/common.json';
import type { CollectionTagChange, CollectionTagReport } from './collectionTagTypes';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let TagButton: typeof import('./CollectionTagButton').default;
let Feedback: typeof import('./CollectionTagFeedback').default;
let dispose: () => void;

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  const { initReactI18next } = await import('react-i18next');
  const { default: i18next } = await import('i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false },
  });
  const state = {
    workflow: { stages: [{ value: 'stage-one' }, { value: 'stage-two' }] },
    taglibrary: { groups: [{ tags: ['known'] }] },
  };
  inject('react-redux', { useSelector: (selector: (state: unknown) => unknown) => selector(state) });
  ({ default: TagButton } = await import('./CollectionTagButton'));
  ({ default: Feedback } = await import('./CollectionTagFeedback'));
});
afterEach(() => rtl.cleanup());
after(async () => {
  // MUI restores focus to a dialog trigger on the next tick.
  await new Promise((resolve) => setTimeout(resolve, 0));
  restore();
  dispose();
});

const entries: IndexEntry[] = [
  { name: 'same.jpg', path: 'one/same.jpg', tags: ['ready'] },
  { name: 'same.jpg', path: 'two/same.jpg', tags: ['pending'] },
  { name: 'image [locked].jpg', path: 'image [locked].jpg', tags: ['locked'] },
].map((entry, i) => ({
  ...entry, size: 64, isDir: false, ext: 'jpg', mtime: 123, identity: String(i).repeat(64),
}));
const files: DirEntry[] = entries.map(({ name, path }) => ({
  name, path: 'C:\\root\\' + path.replaceAll('/', '\\'), size: 64,
  extension: 'jpg', isFile: true, isDirectory: false, modified: '',
}));

function showEditor(selected: DirEntry[] = files.slice(1), disabled = false, rows = entries) {
  const changes: CollectionTagChange[] = [];
  const view = rtl.render(
    <TagButton entries={rows} rootPath="C:\root" selected={selected} disabled={disabled}
      onApply={(change) => changes.push(change)} />
  );
  const trigger = view.getByTestId('collection-edit-tags') as HTMLButtonElement;
  rtl.fireEvent.click(trigger);
  const field = (action: 'add' | 'remove') =>
    rtl.within(view.getByTestId(`collection-${action}-tags`)).getByRole('combobox');
  const type = (action: 'add' | 'remove', value: string) => {
    rtl.fireEvent.change(field(action), { target: { value } });
  };
  const apply = () => view.getByTestId('collection-apply-tags') as HTMLButtonElement;
  return { changes, view, trigger, field, type, apply };
}

describe('Collection tag editor', () => {
  it('explains why a legacy hit without a file identity cannot be submitted', () => {
    const { view, type, apply, changes } = showEditor(files.slice(0, 2), false, [
      entries[0], { ...entries[1], identity: undefined },
    ]);
    type('add', 'known');
    assert.ok(view.getByText(en.collectionTagNoIdentity));
    assert.ok(apply().disabled);
    rtl.fireEvent.click(view.getByText('Cancel'));
    assert.deepEqual(changes, []);
    assert.ok(view.queryByRole('dialog') === null);
  });

  it('disables the trigger for an empty or blocked selection', () => {
    for (const selected of [[], files]) {
      const editor = showEditor(selected, selected.length > 0);
      assert.ok(editor.trigger.disabled);
      assert.ok(editor.view.queryByRole('dialog') === null);
      editor.view.unmount();
    }
  });

  it('previews exact paths, accepts suggestions and submits the final input without Enter', () => {
    const { changes, view, field, type, apply } = showEditor();
    assert.ok(view.getByTitle(files[1].path));
    assert.ok(view.queryByTitle(files[0].path) === null);
    assert.ok(apply().disabled);
    type('add', 'kno');
    rtl.fireEvent.click(view.getByRole('option', { name: 'known' }));
    type('add', 'today');
    rtl.fireEvent.keyDown(field('add'), { key: 'Enter' });
    type('remove', 'pending');
    rtl.fireEvent.blur(field('remove'));
    const submit = apply();
    assert.ok(!submit.disabled);
    rtl.fireEvent.click(submit);
    rtl.fireEvent.click(submit);
    assert.deepEqual(changes, [{ add: ['known', resolveInputTag('today')], remove: ['pending'] }]);
    assert.ok(view.queryByRole('dialog') === null);
  });

  it('blocks attempts to remove namesake or filename tags and rejects conflicting actions', () => {
    const { changes, view, type, apply } = showEditor();
    for (const tag of ['locked', 'ready']) {
      type('remove', tag);
      assert.ok(apply().disabled);
      assert.ok(view.getByText(en.collectionTagNotRemovable));
    }
    type('remove', 'pending');
    type('add', 'pending');
    assert.ok(view.getByText(en.collectionTagBoth));
    assert.ok(apply().disabled);
    type('add', 'bad tag');
    assert.ok(view.getByText(en.collectionTagInvalid));
    assert.ok(apply().disabled);
    rtl.fireEvent.click(view.getByText('Cancel'));
    assert.deepEqual(changes, []);
    assert.ok(view.queryByRole('dialog') === null);
  });

  it('keeps IME Enter in the input and catches mutually exclusive workflow stages', () => {
    const { view, field, type, apply } = showEditor();
    type('add', 'stage-one');
    rtl.fireEvent.keyDown(field('add'), { key: 'Enter', isComposing: true });
    assert.equal((field('add') as HTMLInputElement).value, 'stage-one');
    rtl.fireEvent.keyDown(field('add'), { key: 'Enter' });
    type('add', 'stage-two');
    assert.ok(apply().disabled);
    assert.ok(view.getByText(en.collectionTagConflict));
    rtl.fireEvent.click(view.getByText('Cancel'));
    assert.ok(view.queryByRole('dialog') === null);
  });
});

const report: CollectionTagReport = {
  saved: 2,
  failures: [{ filePath: files[1].path, error: 'locked' }],
  indexErrors: [{ filePath: files[0].path, error: 'index busy' }],
  uncertain: [files[2].path],
};

describe('Collection tag feedback', () => {
  it('shows restored intent and explicitly clears the record without retrying on a read-only source', () => {
    let dismissed = false;
    const view = rtl.render(<Feedback report={{ ...report, indexErrors: [], uncertain: [] }}
      restored change={{ add: ['done'], remove: ['pending'] }} busy={false}
      onDismiss={() => { dismissed = true; }} onRefresh={() => assert.fail()} />);
    assert.ok(view.getByText(en.collectionTagRestored));
    assert.ok(view.getByText(en.collectionTagAdd + ' · done'));
    assert.ok(view.getByText(en.collectionTagRemove + ' · pending'));
    assert.ok(view.queryByTestId('collection-retry-failed') === null);
    rtl.fireEvent.click(view.getByRole('button', { name: en.collectionTagForget }));
    assert.ok(dismissed);
  });

  it('keeps unconfirmed and stale-index paths out of write retries', () => {
    const events: (string | undefined)[] = [];
    const view = rtl.render(<Feedback report={report} busy={false}
      onRetry={(path) => events.push(path)} onRefresh={() => events.push('refresh')} />);
    assert.ok(view.getByText(/Saved 2 · Failed 1/));
    assert.ok(view.queryByTestId('collection-tag-dismiss') === null);
    rtl.fireEvent.click(view.getByTestId('collection-tag-details'));
    assert.equal(view.getAllByTestId('collection-tag-pending').length, 2);
    assert.equal(view.getAllByTestId('collection-retry-one').length, 1);
    assert.ok(view.getByTitle(files[1].path));
    rtl.fireEvent.click(view.getByTestId('collection-retry-one'));
    assert.ok(view.queryByRole('dialog') === null);
    rtl.fireEvent.click(view.getByTestId('collection-retry-failed'));
    rtl.fireEvent.click(view.getByTestId('collection-tag-refresh'));
    assert.deepEqual(events, [files[1].path, undefined, 'refresh']);
  });

  it('limits mounted details, handles a read-only transition and disables actions during writes', () => {
    const failures = Array.from({ length: 1001 }, (_, i) => ({ filePath: '/folder/' + i, error: 'refused' }));
    const view = rtl.render(<Feedback report={{ ...report, failures }} busy={false}
      onRefresh={() => assert.fail()} />);
    assert.ok(view.queryByTestId('collection-retry-failed') === null);
    rtl.fireEvent.click(view.getByTestId('collection-tag-details'));
    assert.equal(view.getAllByTestId('collection-tag-failure').length, 20);
    assert.ok(view.queryByTestId('collection-retry-one') === null);
    rtl.fireEvent.click(view.getByRole('button', { name: 'Next' }));
    assert.ok(view.getByTitle('/folder/20'));
    rtl.fireEvent.click(view.getByRole('button', { name: 'Close' }));
    assert.ok(view.queryByRole('dialog') === null);
    view.rerender(<Feedback report={report} busy onRetry={() => assert.fail()}
      onRefresh={() => assert.fail()} onDismiss={() => assert.fail()} />);
    for (const action of view.getAllByRole('button')) assert.ok((action as HTMLButtonElement).disabled);
  });
});
