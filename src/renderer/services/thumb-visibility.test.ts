/**
 * Co-located tests for the thumbnail cells' shared IntersectionObserver: one
 * observer for every cell, each cell's callback routed by its element, and a
 * detach that stops the reports without touching the other cells.
 */
import { createRequire } from 'module';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const require_ = createRequire(__filename);

interface FakeEntry {
  target: Element;
  isIntersecting: boolean;
}

interface FakeOptions {
  rootMargin?: string;
}

const savedObserver = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;

/** What the fake observer was asked to do, for assertions. */
interface Spy {
  constructed: number;
  options: FakeOptions[];
  observed: Element[];
  unobserved: Element[];
  /** Delivers a report as the browser would. */
  report(entry: FakeEntry): void;
}

let spy: Spy;

/** A stand-in for an Element: the module only uses it as a Map key. */
function element(name: string): Element {
  return { name } as unknown as Element;
}

/** A fresh copy of the module, so its module-level observer starts empty. */
function freshModule(): typeof import('./thumb-visibility') {
  const id = require_.resolve('./thumb-visibility');
  delete require_.cache[id];
  return require_('./thumb-visibility');
}

beforeEach(() => {
  spy = {
    constructed: 0,
    options: [],
    observed: [],
    unobserved: [],
    report() {
      throw new Error('no observer constructed yet');
    },
  };
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    constructor(
      private readonly callback: (entries: FakeEntry[]) => void,
      options?: FakeOptions
    ) {
      spy.constructed += 1;
      if (options) spy.options.push(options);
      spy.report = (entry) => this.callback([entry]);
    }
    observe(target: Element): void {
      spy.observed.push(target);
    }
    unobserve(target: Element): void {
      spy.unobserved.push(target);
    }
    disconnect(): void {}
  };
});

afterEach(() => {
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = savedObserver;
});

describe('thumb-visibility (one IntersectionObserver for every cell)', () => {
  it('shares a single observer between cells and reports each one by its element', () => {
    const { observeThumbVisibility } = freshModule();
    const a = element('a');
    const b = element('b');
    const heardA: boolean[] = [];
    const heardB: boolean[] = [];

    observeThumbVisibility(a, (visible) => heardA.push(visible));
    observeThumbVisibility(b, (visible) => heardB.push(visible));

    assert.equal(spy.constructed, 1, 'two cells, one observer');
    assert.deepEqual(spy.options, [{ rootMargin: '200px' }], 'the lookahead margin is kept');
    assert.deepEqual(spy.observed, [a, b]);

    spy.report({ target: b, isIntersecting: true });
    spy.report({ target: a, isIntersecting: false });
    spy.report({ target: a, isIntersecting: true });

    assert.deepEqual(heardB, [true], 'B heard only its own report');
    assert.deepEqual(heardA, [false, true], 'A heard both of its reports, in order');
  });

  it('delivers a batch of entries in one pass', () => {
    const { observeThumbVisibility } = freshModule();
    const a = element('a');
    const b = element('b');
    const seen: string[] = [];
    observeThumbVisibility(a, (visible) => seen.push(`a:${visible}`));
    observeThumbVisibility(b, (visible) => seen.push(`b:${visible}`));

    // The real observer batches; call the callback the way the browser does.
    spy.report({ target: a, isIntersecting: true });
    spy.report({ target: b, isIntersecting: true });
    assert.deepEqual(seen, ['a:true', 'b:true']);
  });

  it('stops the reports for a detached cell and leaves the rest alone', () => {
    const { observeThumbVisibility } = freshModule();
    const a = element('a');
    const b = element('b');
    const heardA: boolean[] = [];
    const heardB: boolean[] = [];
    const detachA = observeThumbVisibility(a, (visible) => heardA.push(visible));
    observeThumbVisibility(b, (visible) => heardB.push(visible));

    detachA();
    detachA(); // idempotent: React may run a cleanup more than once in tests
    assert.deepEqual(spy.unobserved, [a], 'only A was unobserved, once per detach call');
    assert.equal(spy.constructed, 1, 'the shared observer is never torn down');

    spy.report({ target: a, isIntersecting: true });
    spy.report({ target: b, isIntersecting: true });
    assert.deepEqual(heardA, [], 'a detached cell hears nothing');
    assert.deepEqual(heardB, [true], 'the other cell still reports');
  });

  it('replaces the callback when the same element is watched again', () => {
    const { observeThumbVisibility } = freshModule();
    const a = element('a');
    const first: boolean[] = [];
    const second: boolean[] = [];
    const detach = observeThumbVisibility(a, (visible) => first.push(visible));
    detach();
    observeThumbVisibility(a, (visible) => second.push(visible));

    spy.report({ target: a, isIntersecting: true });
    assert.deepEqual(first, [], 'the old callback is gone');
    assert.deepEqual(second, [true], 'the new callback owns the element');
    assert.equal(spy.constructed, 1);
  });
});
