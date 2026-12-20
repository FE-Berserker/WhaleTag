import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
import type { TFunction } from 'i18next';

import type { TagGroup } from '../../domain/tag-library';
import { createModuleInjector } from '../../test-support/module-cache';

type SectionModule = typeof import('./TagSection');
type SectionProps = ComponentProps<SectionModule['TagSection']>;
type ChipsProps = ComponentProps<SectionModule['EditTagChips']>;
type TestingLibrary = typeof import('@testing-library/react');
type Calls = Record<string, unknown[][]>;

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);
let TagSection: SectionModule['TagSection'];
let EditTagChips: SectionModule['EditTagChips'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

interface EditorProps {
  tags: string[];
  tagColors: Record<string, string>;
  groups: TagGroup[];
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
  readOnly?: boolean;
}

/** Stands in for the inline editor: shows what it was given, offers add / remove. */
function EditorStub(props: EditorProps) {
  return (
    <div
      data-testid="inline-tag-input"
      data-tags={JSON.stringify(props.tags)}
      data-colors={JSON.stringify(props.tagColors)}
      data-groups={JSON.stringify(props.groups)}
      data-read-only={props.readOnly ? 'yes' : 'no'}
    >
      <button onClick={() => props.onAdd('added')}>stub-add</button>
      <button onClick={() => props.onRemove(props.tags[0])}>stub-remove</button>
    </div>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, cleanup } = await import('@testing-library/react'));
  injector.inject('-/components/InlineTagInput', {
    __esModule: true,
    default: EditorStub,
  });
  const module = require_('./TagSection');
  ({ TagSection, EditTagChips } = module);
});
afterEach(() => cleanup());
after(() => {
  injector.restore();
  cleanupDom?.();
});

const t = ((key: string) => key) as unknown as TFunction;
const groups = [{ id: 'places', name: 'Places' }] as unknown as TagGroup[];

function record(calls: Calls, name: string) {
  return (...args: unknown[]): void => {
    (calls[name] ??= []).push(args);
  };
}

function mountSection(over: Partial<SectionProps> = {}) {
  const calls: Calls = {};
  const props: SectionProps = {
    tags: [],
    tagColors: {},
    groups,
    t,
    onAdd: record(calls, 'add'),
    onRemove: record(calls, 'remove'),
    readOnly: false,
    ...over,
  };
  return { view: render(<TagSection {...props} />), calls };
}

function mountChips(tags: string[], labels: string[], over: Partial<ChipsProps> = {}) {
  const calls: Calls = {};
  const props: ChipsProps = {
    visibleTags: tags,
    visibleTagLabels: labels as ChipsProps['visibleTagLabels'],
    tagColors: {},
    tagShape: 'rounded',
    onEditTag: record(calls, 'edit'),
    t,
    ...over,
  };
  return { view: render(<EditTagChips {...props} />), calls };
}

describe('TagSection', () => {
  it('shows the caption and hands the tags to the inline editor', () => {
    const { view } = mountSection({ tags: ['trip'], tagColors: { trip: '#123456' } });
    view.getByText('tags');
    const editor = view.getByTestId('inline-tag-input');
    assert.equal(editor.getAttribute('data-tags'), '["trip"]');
    assert.equal(editor.getAttribute('data-colors'), '{"trip":"#123456"}');
    assert.equal(editor.getAttribute('data-groups'), JSON.stringify(groups));
    assert.equal(editor.getAttribute('data-read-only'), 'no');
  });

  it('wires add and remove to the tray', () => {
    const { view, calls } = mountSection({ tags: ['trip'] });
    fireEvent.click(view.getByRole('button', { name: 'stub-add' }));
    assert.deepEqual(calls.add, [['added']]);
    fireEvent.click(view.getByRole('button', { name: 'stub-remove' }));
    assert.deepEqual(calls.remove, [['trip']]);
  });

  it('locks the editor on a read-only location', () => {
    const { view } = mountSection({ readOnly: true });
    assert.equal(view.getByTestId('inline-tag-input').getAttribute('data-read-only'), 'yes');
  });
});

describe('EditTagChips', () => {
  it('renders nothing without tags', () => {
    const { view } = mountChips([], []);
    assert.equal(view.container.childElementCount, 0);
  });

  it('labels each chip and reports the chip that was clicked', () => {
    const { view, calls } = mountChips(['trip', 'sea'], ['Trip', 'Sea']);
    const chips = view.getAllByRole('button');
    assert.deepEqual(
      chips.map((chip) => chip.textContent),
      ['Trip', 'Sea']
    );
    fireEvent.click(chips[1]);
    assert.deepEqual(calls.edit, [['sea']]);
  });
});
