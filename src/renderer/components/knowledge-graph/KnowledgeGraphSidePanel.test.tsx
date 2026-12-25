import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;
let KnowledgeGraphSidePanel: typeof import('./KnowledgeGraphSidePanel').KnowledgeGraphSidePanel;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  ({ KnowledgeGraphSidePanel } = await import('./KnowledgeGraphSidePanel'));
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
after(() => cleanupDom?.());

describe('KnowledgeGraphSidePanel', () => {
  it('shows its title and body and reports the close button', () => {
    let closed = 0;
    const view = render(
      <KnowledgeGraphSidePanel title="Graph settings" onClose={() => { closed += 1; }}>
        <div>body</div>
      </KnowledgeGraphSidePanel>,
    );
    assert.ok(view.getByText('Graph settings'), 'the panel shows its title');
    assert.ok(view.getByText('body'), 'the panel shows its body');
    const closeButton = view.container.querySelector('button');
    assert.ok(closeButton, 'the panel has a close button');
    fireEvent.click(closeButton);
    assert.equal(closed, 1);
  });
});
