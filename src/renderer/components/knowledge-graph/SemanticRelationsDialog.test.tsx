import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SemanticRelation, SemanticRelationDraft } from '../../../shared/semantic-relations';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let screen: TestingLibrary['screen'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;
let SemanticRelationsDialog: typeof import('./SemanticRelationsDialog').default;

const relation: SemanticRelation = {
  id: 'rel_1', source: { kind: 'tag', tag: 'Music' }, target: { kind: 'tag', tag: 'Classical' }, type: 'broader',
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
};

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react'));
  ({ default: SemanticRelationsDialog } = await import('./SemanticRelationsDialog'));
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
after(() => cleanupDom?.());

function dialog(overrides: Partial<Parameters<typeof SemanticRelationsDialog>[0]> = {}) {
  return render(
    <SemanticRelationsDialog
      open
      availableTags={['Music', 'Classical', 'Score']}
      relations={[relation]}
      mutating={false}
      onClose={() => undefined}
      onBrowse={async () => null}
      onSave={async (draft) => ({ ...relation, ...draft, id: draft.id ?? 'rel_new' })}
      onDelete={async () => undefined}
      onDeleteMany={async (ids) => ({ deletedIds: ids, missingIds: [] })}
      {...overrides}
    />
  );
}

describe('SemanticRelationsDialog', () => {
  it('creates a relation from accessible source/type/target controls', async () => {
    const saved: SemanticRelationDraft[] = [];
    dialog({ onSave: async (draft) => { saved.push(draft); return { ...relation, ...draft, id: 'rel_new' }; } });
    fireEvent.change(screen.getByTestId('kg-relation-source'), { target: { value: 'Score' } });
    fireEvent.change(screen.getByTestId('kg-relation-target'), { target: { value: 'Music' } });
    fireEvent.click(screen.getByTestId('kg-relation-save'));
    await waitFor(() => assert.equal(saved.length, 1));
    assert.deepEqual(saved[0], { source: { kind: 'tag', tag: 'Score' }, target: { kind: 'tag', tag: 'Music' }, type: 'related' });
  });

  it('loads an existing statement for editing and preserves its id', async () => {
    const saved: SemanticRelationDraft[] = [];
    dialog({ onSave: async (draft) => { saved.push(draft); return { ...relation, ...draft, id: relation.id }; } });
    fireEvent.click(screen.getByTestId('kg-relation-edit-rel_1'));
    assert.equal((screen.getByTestId('kg-relation-source') as HTMLInputElement).value, 'Music');
    fireEvent.change(screen.getByTestId('kg-relation-target'), { target: { value: 'Opera' } });
    fireEvent.click(screen.getByTestId('kg-relation-save'));
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].id, 'rel_1');
    assert.deepEqual(saved[0].target, { kind: 'tag', tag: 'Opera' });
  });

  it('requires confirmation before deleting a statement', async () => {
    const deleted: string[] = [];
    dialog({ onDelete: async (id) => { deleted.push(id); } });
    fireEvent.click(screen.getByTestId('kg-relation-delete-rel_1'));
    assert.deepEqual(deleted, []);
    fireEvent.click(screen.getByTestId('kg-relation-confirm-delete'));
    await waitFor(() => assert.deepEqual(deleted, ['rel_1']));
  });

  it('shows backend validation instead of closing or losing the draft', async () => {
    dialog({ onSave: async () => { throw new Error('This semantic relationship already exists'); } });
    fireEvent.change(screen.getByTestId('kg-relation-source'), { target: { value: 'Music' } });
    fireEvent.change(screen.getByTestId('kg-relation-target'), { target: { value: 'Classical' } });
    fireEvent.click(screen.getByTestId('kg-relation-save'));
    await screen.findByText('This semantic relationship already exists');
    assert.equal((screen.getByTestId('kg-relation-source') as HTMLInputElement).value, 'Music');
  });

  it('paginates the complete filtered set and selects every filtered relation for one batch delete', async () => {
    const relations = Array.from({ length: 120 }, (_, index) => ({
      ...relation,
      id: `rel_${index}`,
      source: { kind: 'tag', tag: `S${String(index).padStart(3, '0')}` } as const,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    const deleted: string[][] = [];
    dialog({ relations, onDeleteMany: async (ids) => { deleted.push(ids); return { deletedIds: ids, missingIds: [] }; } });
    assert.equal(screen.getAllByTestId(/^kg-relation-rel_/).length, 50);
    fireEvent.change(screen.getByTestId('kg-relation-filter'), { target: { value: 'S1' } });
    assert.equal(screen.getAllByTestId(/^kg-relation-rel_/).length, 20);
    fireEvent.change(screen.getByTestId('kg-relation-filter'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('kg-relation-select-page'));
    fireEvent.click(screen.getByTestId('kg-relation-select-filtered'));
    fireEvent.click(screen.getByTestId('kg-relation-delete-selected'));
    fireEvent.click(screen.getByTestId('kg-relation-confirm-bulk-delete'));
    await waitFor(() => assert.equal(deleted.length, 1));
    assert.equal(deleted[0].length, 120);
    assert.equal(new Set(deleted[0]).size, 120);
  });

  it('drops only the selected relations the filter hides and keeps the rest selected', async () => {
    const second: SemanticRelation = { ...relation, id: 'rel_2', source: { kind: 'tag', tag: 'Opera' }, updatedAt: '2026-01-02' };
    const third: SemanticRelation = { ...relation, id: 'rel_3', source: { kind: 'tag', tag: 'Jazz' }, updatedAt: '2026-01-03' };
    const view = dialog({ relations: [relation, second, third] });
    const checked = (id: string) => (screen.getByTestId(`kg-relation-select-${id}`) as HTMLInputElement).checked;
    fireEvent.click(screen.getByTestId('kg-relation-select-rel_1'));
    fireEvent.click(screen.getByTestId('kg-relation-select-rel_2'));
    assert.ok(screen.getByTestId('kg-relation-delete-selected'));
    fireEvent.change(screen.getByTestId('kg-relation-filter'), { target: { value: 'Jazz' } });
    assert.equal(screen.getAllByTestId(/^kg-relation-rel_/).length, 1);
    // Music and Opera no longer match, so a bulk delete must not be able to reach them.
    await waitFor(() => assert.ok(screen.queryByTestId('kg-relation-delete-selected') === null, 'the hidden selections are dropped'));
    fireEvent.change(screen.getByTestId('kg-relation-filter'), { target: { value: '' } });
    assert.equal(checked('rel_1'), false);
    assert.equal(checked('rel_2'), false);
    assert.equal(checked('rel_3'), false);
    // Narrowing the filter keeps every selected relation that still matches.
    fireEvent.click(screen.getByTestId('kg-relation-select-rel_1'));
    fireEvent.click(screen.getByTestId('kg-relation-select-rel_3'));
    fireEvent.change(screen.getByTestId('kg-relation-filter'), { target: { value: 'Jazz' } });
    assert.ok(screen.getByTestId('kg-relation-delete-selected'), 'the matching selection survives');
    fireEvent.change(screen.getByTestId('kg-relation-filter'), { target: { value: '' } });
    assert.equal(checked('rel_1'), false);
    assert.equal(checked('rel_3'), true);
    // A relation removed elsewhere leaves the selection; the rest stays selected.
    fireEvent.click(screen.getByTestId('kg-relation-select-rel_1'));
    view.rerender(
      <SemanticRelationsDialog
        open
        availableTags={['Music', 'Classical', 'Score']}
        relations={[relation]}
        mutating={false}
        onClose={() => undefined}
        onBrowse={async () => null}
        onSave={async (draft) => ({ ...relation, ...draft, id: draft.id ?? 'rel_new' })}
        onDelete={async () => undefined}
        onDeleteMany={async (ids) => ({ deletedIds: ids, missingIds: [] })}
      />
    );
    await waitFor(() => assert.ok(screen.queryByTestId('kg-relation-select-rel_3') === null, 'the vanished relation is pruned'));
    assert.equal(checked('rel_1'), true);
  });
});
