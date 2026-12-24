import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { KnowledgeNetworkNode } from '-/domain/knowledge-network';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let screen: TestingLibrary['screen'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;
let SemanticPathDialog: typeof import('./SemanticPathDialog').SemanticPathDialog;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react'));
  ({ SemanticPathDialog } = await import('./SemanticPathDialog'));
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
after(() => cleanupDom?.());

const nodes: KnowledgeNetworkNode[] = ['a', 'b', 'c'].map((tag) => ({ id: `tag:${tag}`, kind: 'tag', label: `Node ${tag}`, tag, count: 1 }));

describe('SemanticPathDialog', () => {
  it('keeps draft endpoints and direction when upstream nodes change identity', async () => {
    const queries: unknown[] = [];
    const view = render(
      <SemanticPathDialog
        open
        nodes={nodes}
        initialSourceId="tag:a"
        onClose={() => undefined}
        onFind={(query) => queries.push(query)}
      />
    );
    const target = screen.getByTestId('kg-path-target');
    fireEvent.change(target, { target: { value: 'Node b' } });
    fireEvent.click(await screen.findByRole('option', { name: /Node b/ }));
    await waitFor(() => assert.equal((target as HTMLInputElement).value, 'Node b'));
    fireEvent.click(screen.getByTestId('kg-path-undirected'));
    view.rerender(
      <SemanticPathDialog
        open
        nodes={[...nodes]}
        initialSourceId="tag:a"
        onClose={() => undefined}
        onFind={(query) => queries.push(query)}
      />
    );
    assert.equal((target as HTMLInputElement).value, 'Node b');
    assert.equal(screen.getByTestId('kg-path-undirected').getAttribute('aria-pressed'), 'true');
    fireEvent.click(screen.getByTestId('kg-path-submit'));
    assert.deepEqual(queries, [{ sourceId: 'tag:a', targetId: 'tag:b', direction: 'undirected' }]);
  });
});
