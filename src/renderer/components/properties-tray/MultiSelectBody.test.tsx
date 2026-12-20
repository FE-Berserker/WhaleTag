import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import { resolveInputTag } from '../../../shared/smart-tags';
import type { TagGroup } from '../../domain/tag-library';
import type { WorkflowStage } from '../../domain/workflow';
import { createModuleInjector } from '../../test-support/module-cache';

type Module = typeof import('./MultiSelectBody');
type Props = ComponentProps<Module['MultiSelectBody']>;
type TestingLibrary = typeof import('@testing-library/react');
type Calls = Record<string, unknown[][]>;

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);
let MultiSelectBody: Module['MultiSelectBody'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, cleanup } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: {} } },
  });
  // The chips are tested with the file list; here they only need to report a click.
  injector.inject('-/components/QuickTagChips', {
    __esModule: true,
    SmartTagChip: ({
      def,
      onClick,
    }: {
      def: { functionality: string };
      onClick: () => void;
    }) => (
      <button data-smart={def.functionality} onClick={onClick}>
        {def.functionality}
      </button>
    ),
    StageChip: ({ value, onClick }: { value: string; onClick: () => void }) => (
      <button data-stage={value} onClick={onClick}>
        {value}
      </button>
    ),
    PeriodChip: ({ onClick }: { onClick: () => void }) => (
      <button data-period="" onClick={onClick}>
        period
      </button>
    ),
  });
  injector.inject('-/components/InlineTagInput', {
    __esModule: true,
    default: ({
      tags,
      readOnly,
      onAdd,
      onRemove,
    }: {
      tags: string[];
      readOnly?: boolean;
      onAdd: (tag: string) => void;
      onRemove: (tag: string) => void;
    }) => (
      <div
        data-testid="inline-tag-input"
        data-tags={JSON.stringify(tags)}
        data-read-only={readOnly ? 'yes' : 'no'}
      >
        <button onClick={() => onAdd('added')}>stub-add</button>
        <button onClick={() => onRemove(tags[0])}>stub-remove</button>
      </div>
    ),
  });
  MultiSelectBody = require_('./MultiSelectBody').MultiSelectBody;
});
afterEach(() => cleanup());
after(() => {
  injector.restore();
  cleanupDom?.();
});

/** Stands in for i18next: keys stand for their texts, counts are filled in. */
const t = ((key: string, options?: Record<string, unknown>) => {
  if (key === 'nSelected') return `${options?.count} selected`;
  if (key === 'selectedSummary')
    return `${options?.folders} folders, ${options?.files} files`;
  return key;
}) as unknown as TFunction;
const entry = (name: string, isDirectory = false): DirEntry => ({
  name,
  path: `C:\\Files\\${name}`,
  isDirectory,
  isFile: !isDirectory,
  size: 1,
  modified: '2026-12-01T00:00:00.000Z',
  extension: isDirectory ? '' : 'txt',
});
const stages: WorkflowStage[] = [
  { id: 'draft', value: 'draft', color: '#111111' },
  { id: 'review', value: 'review', color: '#222222' },
  { id: 'done', value: 'done', color: '#333333' },
];
const stageValues = stages.map((stage) => stage.value);

function record(calls: Calls, name: string) {
  return (...args: unknown[]): void => {
    (calls[name] ??= []).push(args);
  };
}

function mount(over: Partial<Props> = {}) {
  const calls: Calls = {};
  const asyncRecord = (name: string) => (...args: unknown[]): Promise<void> => {
    record(calls, name)(...args);
    return Promise.resolve();
  };
  const props: Props = {
    entries: [entry('a.txt'), entry('b.txt'), entry('c', true)],
    commonTags: [],
    tagColors: {},
    tagGroups: [] as unknown as TagGroup[],
    t,
    readOnly: false,
    stages,
    stageValues,
    tagActions: {
      addSmartTag: asyncRecord('addSmartTag'),
      setRating: asyncRecord('setRating'),
      setWorkflow: asyncRecord('setWorkflow'),
      setQuadrant: asyncRecord('setQuadrant'),
      setPeriod: asyncRecord('setPeriod'),
    },
    openPeriodDialog: record(calls, 'openPeriodDialog') as Props['openPeriodDialog'],
    handleAddTag: record(calls, 'add'),
    handleRemoveTag: record(calls, 'removeTag'),
    ...over,
  };
  return { view: render(<MultiSelectBody {...props} />), calls };
}

describe('MultiSelectBody', () => {
  it('counts the selection and summarises what it holds', () => {
    const { view } = mount();
    view.getByText('3 selected');
    view.getByText('1 folders, 2 files');
  });

  it('hands the common tags and the tray handlers to the inline editor', () => {
    const { view, calls } = mount({ commonTags: ['trip'] });
    assert.equal(view.getByTestId('inline-tag-input').getAttribute('data-tags'), '["trip"]');
    fireEvent.click(view.getByRole('button', { name: 'stub-add' }));
    assert.deepEqual(calls.add, [['added']]);
    fireEvent.click(view.getByRole('button', { name: 'stub-remove' }));
    assert.deepEqual(calls.removeTag, [['trip']]);
  });

  it('runs the quick-add rows through the shared actions', () => {
    const { view, calls } = mount();
    fireEvent.click(view.getByRole('button', { name: 'review' }));
    assert.deepEqual(calls.setWorkflow, [['review', ['draft', 'review', 'done']]]);

    fireEvent.click(view.getByRole('button', { name: 'period' }));
    assert.equal(calls.openPeriodDialog?.length, 1);
    const [dialogArgs] = calls.openPeriodDialog[0] as [{ onConfirm: (period: string) => void }];
    dialogArgs.onConfirm('20260101-20260110');
    assert.deepEqual(calls.setPeriod, [['20260101-20260110']]);

    fireEvent.click(view.getByRole('button', { name: 'today' }));
    assert.deepEqual(calls.addSmartTag, [[resolveInputTag('today')]]);
  });

  it('shows the workflow row only with configured stages', () => {
    const { view } = mount({ stages: [], stageValues: [] });
    assert.ok(view.queryByRole('button', { name: 'review' }) === null, 'no stage chips');
    view.getByRole('button', { name: 'today' });
  });

  it('hides the quick-add rows and locks the editor on a read-only location', () => {
    const { view } = mount({ readOnly: true });
    assert.ok(view.queryByRole('button', { name: 'today' }) === null, 'no smart chips');
    assert.ok(view.queryByRole('button', { name: 'period' }) === null, 'no period chip');
    assert.ok(view.queryByRole('button', { name: 'review' }) === null, 'no stage chips');
    assert.equal(view.getByTestId('inline-tag-input').getAttribute('data-read-only'), 'yes');
  });
});
