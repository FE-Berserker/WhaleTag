/**
 * "Show me" coach spotlights (docs/10 §18): targets resolve by priority, the
 * overlay (dimmed window, ring, callout) comes and goes with the highlight
 * class, Esc / click / the button close it, and the hook reports whether the
 * control is on screen so callers can hide the affordance.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import type { CoachTarget } from './useCoachHighlight';

let rtl: typeof import('@testing-library/react');
let mod: typeof import('./useCoachHighlight');
let dispose: () => void;

function mount(attrs: Record<string, string>) {
  const el = document.createElement('div');
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  document.body.appendChild(el);
  return el;
}

/** jsdom lays nothing out — give the control a place so positioning can be checked. */
function place(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
}

function overlay(): HTMLElement | null {
  return document.getElementById('whale-coach-overlay');
}

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  mod = await import('./useCoachHighlight');
});
afterEach(() => {
  rtl.cleanup();
  mod.clearCoachHighlight();
  document.head.querySelector('#whale-coach-highlight-style')?.remove();
});
after(() => dispose());

describe('useCoachHighlight', () => {
  it('returns null (and spotlights nothing) when the target is not rendered', () => {
    assert.equal(mod.findCoachTarget('views'), null);
    assert.equal(mod.highlightCoachTarget('views'), null);
    assert.ok(document.head.querySelector('#whale-coach-highlight-style') === null);
    assert.ok(overlay() === null);
  });

  it('resolves targets by priority and spotlights the first match', () => {
    const list = mount({ 'data-testid': 'view-list' });
    const tray = mount({ 'data-coach-target': 'properties-tray' });
    try {
      assert.equal(mod.findCoachTarget('properties'), tray, 'tray beats the list fallback');
      assert.equal(mod.highlightCoachTarget('properties'), tray);
      assert.ok(tray.classList.contains(mod.COACH_HIGHLIGHT_CLASS));
      assert.ok(document.head.querySelector('#whale-coach-highlight-style') !== null);
      assert.ok(overlay() !== null);

      // A second highlight replaces the first instead of stacking.
      const search = mount({ 'data-coach-target': 'search-bar' });
      try {
        mod.highlightCoachTarget('search');
        assert.ok(!tray.classList.contains(mod.COACH_HIGHLIGHT_CLASS));
        assert.ok(search.classList.contains(mod.COACH_HIGHLIGHT_CLASS));
        assert.equal(document.querySelectorAll('#whale-coach-overlay').length, 1);
        mod.clearCoachHighlight();
        assert.ok(!search.classList.contains(mod.COACH_HIGHLIGHT_CLASS));
        assert.ok(overlay() === null, 'clear removes the overlay');
      } finally {
        search.remove();
      }
      // Without the tray, the same target falls back to the list viewport.
      tray.remove();
      assert.equal(mod.findCoachTarget('properties'), list);
    } finally {
      list.remove();
      tray.remove();
    }
  });

  it('resolves the view-specific targets to their anchor, then to the view root', () => {
    const cases: [CoachTarget, string, string][] = [
      ['board', 'task-subviews', 'task-view'],
      ['calendar', 'calendar-toolbar', 'calendar-view'],
      ['graph', 'kg-graph-mode', 'knowledge-graph-view'],
    ];
    for (const [target, anchor, root] of cases) {
      const viewRoot = mount({ 'data-testid': root });
      const control = mount({ 'data-coach-target': anchor });
      try {
        assert.equal(mod.findCoachTarget(target), control, `${target}: anchor first`);
        control.remove();
        assert.equal(mod.findCoachTarget(target), viewRoot, `${target}: view root as fallback`);
      } finally {
        viewRoot.remove();
        control.remove();
      }
    }
  });

  it('dims everything but a padded cut-out and repeats the tip in a callout', () => {
    const target = mount({ 'data-coach-target': 'add-location' });
    try {
      place(target, 100, 50, 80, 24);
      mod.highlightCoachTarget('add-location', {
        title: 'Add a location',
        body: 'Pick a folder. Nothing is copied or moved.',
        dismissLabel: 'Got it',
        closeHint: 'Click anywhere or press Esc to close',
      });
      const root = overlay();
      assert.ok(root !== null);
      assert.equal(root.getAttribute('role'), 'dialog');
      assert.equal(root.getAttribute('aria-modal'), 'true');
      assert.equal(root.getAttribute('aria-label'), 'Add a location');
      assert.ok(root.textContent?.includes('Pick a folder. Nothing is copied or moved.'));

      const hole = root.querySelector<HTMLElement>('.whale-coach-hole');
      assert.ok(hole !== null, 'cut-out element');
      assert.equal(hole.style.left, '94px', '6 px of air on the left');
      assert.equal(hole.style.top, '44px');
      assert.equal(hole.style.width, '92px');
      assert.equal(hole.style.height, '36px');

      const callout = root.querySelector<HTMLElement>('.whale-coach-callout');
      assert.ok(callout !== null);
      assert.equal(callout.dataset.placement, 'below', 'plenty of room under a control near the top');
      assert.equal(callout.style.top, '92px', '12 px under the ring');
      const ok = root.querySelector<HTMLButtonElement>('.whale-coach-ok');
      assert.ok(ok !== null);
      assert.equal(ok.textContent, 'Got it');
      assert.equal(ok.type, 'button');
      assert.ok(root.textContent?.includes('Click anywhere or press Esc to close'));
      assert.equal(document.activeElement, ok, 'focus moves into the callout');
    } finally {
      target.remove();
    }
  });

  it('closes on the button, on a click outside the callout, and on Esc', () => {
    const target = mount({ 'data-coach-target': 'search-bar' });
    try {
      place(target, 400, 300, 200, 32);
      // Clicking inside the callout (but not the button) keeps it up.
      mod.highlightCoachTarget('search');
      overlay()?.querySelector('.whale-coach-body')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      overlay()
        ?.querySelector('.whale-coach-callout')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      assert.ok(overlay() !== null, 'the callout itself is not a close target');
      // The button must carry its own close handler: the callout stops
      // bubbled clicks, so a real click on "Got it" never reaches the root
      // (in the running app the overlay just sat there). Check the strict
      // form first — a click that does not bubble at all.
      overlay()?.querySelector('.whale-coach-ok')?.dispatchEvent(new MouseEvent('click'));
      assert.ok(overlay() === null, 'button closes without relying on the root listener');
      assert.ok(!target.classList.contains(mod.COACH_HIGHLIGHT_CLASS));

      mod.highlightCoachTarget('search');
      overlay()?.querySelector('.whale-coach-ok')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      assert.ok(overlay() === null, 'button closes');
      assert.ok(!target.classList.contains(mod.COACH_HIGHLIGHT_CLASS));

      mod.highlightCoachTarget('search');
      overlay()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      assert.ok(overlay() === null, 'click anywhere closes');

      mod.highlightCoachTarget('search');
      const seen: string[] = [];
      // A stand-in for the page's own keyboard handling (bubble phase).
      const probe = (event: KeyboardEvent): void => {
        seen.push(event.key);
      };
      document.addEventListener('keydown', probe);
      try {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.ok(overlay() === null, 'Esc closes');
        assert.deepEqual(seen, [], 'the page underneath does not get this Esc');
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        assert.deepEqual(seen, ['a'], 'other keys are none of the spotlight\'s business');
      } finally {
        mod.clearCoachHighlight();
        document.removeEventListener('keydown', probe);
      }
    } finally {
      target.remove();
    }
  });

  it('follows the control on resize and scroll, and closes when it leaves the DOM', () => {
    const target = mount({ 'data-coach-target': 'add-location' });
    try {
      place(target, 10, 10, 40, 20);
      mod.highlightCoachTarget('add-location');
      const hole = overlay()?.querySelector<HTMLElement>('.whale-coach-hole');
      assert.ok(hole, 'cut-out element');
      assert.equal(hole.style.left, '12px', 'clamped away from the window edge');
      assert.equal(hole.style.top, '12px');

      place(target, 300, 200, 40, 20);
      // global-jsdom leaves Node's own `Event` global in place; jsdom only
      // accepts its own (same convention as useShareRole.test.tsx).
      window.dispatchEvent(new window.Event('resize'));
      assert.equal(hole.style.left, '294px');

      place(target, 300, 240, 40, 20);
      // Scroll events come from the scrolled element (a list inside the page
      // here) and do not bubble — the hook catches them on capture.
      document.body.dispatchEvent(new window.Event('scroll'));
      assert.equal(hole.style.top, '234px');

      target.remove();
      window.dispatchEvent(new window.Event('resize'));
      assert.ok(overlay() === null, 'nothing left to point at');
    } finally {
      target.remove();
    }
  });

  it('closes by itself after durationMs when asked to', async () => {
    const target = mount({ 'data-coach-target': 'add-location' });
    try {
      mod.highlightCoachTarget('add-location', { durationMs: 5 });
      assert.ok(overlay() !== null);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.ok(overlay() === null);
      assert.ok(!target.classList.contains(mod.COACH_HIGHLIGHT_CLASS));
    } finally {
      target.remove();
    }
  });

  it('reports availability, only spotlights while the target exists, and passes the callout through', () => {
    function Probe({ target, title }: { target: CoachTarget | null; title: string }) {
      const { available, highlight } = mod.useCoachHighlight(target, { title });
      return (
        <output data-testid="probe">
          {String(available)}
          <button type="button" data-testid="go" onClick={highlight}>
            go
          </button>
        </output>
      );
    }
    const view = rtl.render(<Probe target="add-location" title="Add a location" />);
    assert.equal(view.getByTestId('probe').textContent, 'falsego');

    const target = mount({ 'data-coach-target': 'add-location' });
    try {
      // Availability is re-evaluated when the target changes (a new commit),
      // not on every DOM mutation — switch away and back to pick it up.
      view.rerender(<Probe target="search" title="Add a location" />);
      view.rerender(<Probe target="add-location" title="Add a location" />);
      assert.equal(view.getByTestId('probe').textContent, 'truego');
      view.getByTestId('go').click();
      assert.ok(target.classList.contains(mod.COACH_HIGHLIGHT_CLASS));
      assert.ok(overlay()?.textContent?.includes('Add a location'), 'the callout shows the hook\'s text');
      assert.equal(overlay()?.querySelector('.whale-coach-ok')?.textContent, 'OK', 'default button label');
      mod.clearCoachHighlight();
      view.rerender(<Probe target={null} title="Add a location" />);
      assert.equal(view.getByTestId('probe').textContent, 'falsego');
      view.getByTestId('go').click();
      assert.ok(overlay() === null, 'no target, no spotlight');
    } finally {
      target.remove();
    }
  });
});
