import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
import type { TFunction } from 'i18next';

import { createModuleInjector } from '../../test-support/module-cache';

type FieldModule = typeof import('./DescriptionField');
type Props = ComponentProps<FieldModule['DescriptionField']>;
type TestingLibrary = typeof import('@testing-library/react');
type Calls = Record<string, unknown[][]>;

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);
let DescriptionField: FieldModule['DescriptionField'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, cleanup } = await import('@testing-library/react'));
  DescriptionField = require_('./DescriptionField').DescriptionField;
});
afterEach(() => cleanup());
after(() => {
  injector.restore();
  cleanupDom?.();
});

const t = ((key: string) => key) as unknown as TFunction;

function mount(over: Partial<Props> = {}) {
  const calls: Calls = {};
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      (calls[name] ??= []).push(args);
    };
  const props: Props = {
    desc: 'a note',
    t,
    setDesc: record('setDesc') as Props['setDesc'],
    handleDescFocus: record('focus') as Props['handleDescFocus'],
    handleDescBlur: record('blur') as Props['handleDescBlur'],
    handleSaveDescription: record('save') as Props['handleSaveDescription'],
    readOnly: false,
    ...over,
  };
  return { view: render(<DescriptionField {...props} />), calls };
}

describe('DescriptionField', () => {
  it('shows the caption, the text and its placeholder', () => {
    const { view } = mount();
    view.getByText('description');
    const field = view.getByRole('textbox') as HTMLTextAreaElement;
    assert.equal(field.value, 'a note');
    assert.equal(field.placeholder, 'noDescription');
  });

  it('passes typing, focus and blur on to the tray', () => {
    const { view, calls } = mount();
    const field = view.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'new' } });
    assert.deepEqual(calls.setDesc, [['new']]);
    fireEvent.focus(field);
    assert.equal(calls.focus?.length, 1);
    fireEvent.blur(field);
    assert.equal(calls.blur?.length, 1);
    assert.equal(calls.save?.length ?? 0, 0, 'typing alone never saves');
  });

  it('saves on Ctrl+Enter, not on Enter alone and not while an IME is composing', () => {
    const { view, calls } = mount();
    const field = view.getByRole('textbox');
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true });
    assert.equal(calls.save?.length ?? 0, 0, 'the Enter that picks a candidate is not a save');
    fireEvent.keyDown(field, { key: 'Enter' });
    assert.equal(calls.save?.length ?? 0, 0, 'a plain Enter is a line break');
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    assert.equal(calls.save?.length, 1);
  });

  it('is disabled on a read-only location', () => {
    const { view } = mount({ readOnly: true });
    assert.ok((view.getByRole('textbox') as HTMLTextAreaElement).disabled);
  });
});
