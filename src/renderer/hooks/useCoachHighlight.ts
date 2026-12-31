/**
 * "Show me" coach spotlights for the first-run tips strip (`TipsBanner`), the
 * getting-started checklist (`GettingStartedStrip`) and the built-in tutorial
 * (`settings/TutorialSection`) — docs/10 §18.
 *
 * A `CoachTarget` names a control by a stable `data-coach-target` attribute
 * (or an existing `data-testid`); `highlightCoachTarget` scrolls it into view
 * and puts a spotlight on it, the way onboarding tours do: a fixed overlay
 * dims the whole window except a cut-out around the control, a ring marks the
 * cut-out and a callout next to it carries the step's title and body with a
 * dismiss button. Clicking anywhere, Esc or the button closes it; resizing
 * and scrolling reposition it. Pure DOM — no redux, no IPC, no React portal —
 * so it works from the tips strip and from inside the settings dialog alike
 * (the tutorial closes the dialog first, the control it points at lives in
 * the page underneath).
 *
 * Colours come from the `--whale-coach-*` CSS variables published by
 * `<CoachHighlightStyles />`; the fallbacks are MUI's default primary on a
 * white card.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export type CoachTarget =
  | 'add-location'
  | 'views'
  | 'properties'
  | 'search'
  | 'board'
  | 'calendar'
  | 'graph';

/** Selectors in priority order — the first one present in the DOM wins. */
const SELECTORS: Record<CoachTarget, string[]> = {
  'add-location': ['[data-coach-target="add-location"]'],
  views: ['[data-coach-target="view-switcher"]', '[data-testid="view-overflow"]'],
  properties: [
    '[data-coach-target="properties-tray"]',
    '[data-testid="show-compact-properties"]',
    '[data-testid="view-list"]',
    '[data-testid="view-grid"]',
    '[data-testid="gallery-view"]',
  ],
  search: ['[data-coach-target="search-bar"]'],
  // View-specific tips (docs/10 §18): each one names the control that makes
  // the view tick, with the view's own root as the fallback.
  board: ['[data-coach-target="task-subviews"]', '[data-testid="task-view"]'],
  calendar: ['[data-coach-target="calendar-toolbar"]', '[data-testid="calendar-view"]'],
  graph: ['[data-coach-target="kg-graph-mode"]', '[data-testid="knowledge-graph-view"]'],
};

/** Marker class on the spotlit control (also gives `scrollIntoView` some air). */
export const COACH_HIGHLIGHT_CLASS = 'whale-coach-highlight';
/** `id` of the overlay root while a spotlight is up. */
export const COACH_OVERLAY_ID = 'whale-coach-overlay';
const STYLE_ID = 'whale-coach-highlight-style';

/** Space between the control and the ring. */
const HOLE_PADDING = 6;
/** Space between the ring and the callout. */
const CALLOUT_GAP = 12;
/** Nothing comes closer than this to a window edge. */
const VIEWPORT_MARGIN = 12;
/** Callout width — the CSS sets it; this is also the fallback when it cannot be measured. */
const CALLOUT_WIDTH = 340;

export interface CoachCallout {
  /** Short heading (the tip or step title). */
  title?: string;
  /** One or two sentences under the heading (the tip or step body). */
  body?: string;
  /** Label of the dismiss button; a bare "OK" when omitted. */
  dismissLabel?: string;
  /** How else to close, e.g. "Click anywhere or press Esc". */
  closeHint?: string;
}

export interface CoachHighlightOptions extends CoachCallout {
  /** Close by itself after this long; `0` (the default) keeps it up until dismissed. */
  durationMs?: number;
}

const STYLE = `
.whale-coach-overlay {
  position: fixed;
  inset: 0;
  z-index: 2000;
  cursor: pointer;
  animation: whale-coach-fade 0.18s ease-out;
}
.whale-coach-hole {
  position: fixed;
  box-sizing: border-box;
  border-radius: 10px;
  /* ring, glow, then the dimming spread that covers everything else */
  box-shadow:
    0 0 0 2px var(--whale-coach-ring, #1976d2),
    0 0 0 7px var(--whale-coach-glow, rgba(25, 118, 210, 0.22)),
    0 0 0 9999px var(--whale-coach-overlay, rgba(15, 23, 42, 0.56));
  pointer-events: none;
}
.whale-coach-callout {
  position: fixed;
  box-sizing: border-box;
  width: ${CALLOUT_WIDTH}px;
  max-width: calc(100vw - ${VIEWPORT_MARGIN * 2}px);
  padding: 14px 16px;
  border: 1px solid var(--whale-coach-border, rgba(0, 0, 0, 0.12));
  border-radius: 10px;
  background: var(--whale-coach-paper, #ffffff);
  color: var(--whale-coach-text, rgba(0, 0, 0, 0.87));
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
  font-family: inherit;
  cursor: default;
}
.whale-coach-callout::before {
  content: "";
  position: absolute;
  left: var(--caret-x, 50%);
  width: 12px;
  height: 12px;
  margin-left: -6px;
  background: inherit;
  transform: rotate(45deg);
}
.whale-coach-callout[data-placement="below"]::before { top: -6px; }
.whale-coach-callout[data-placement="above"]::before { bottom: -6px; }
.whale-coach-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}
.whale-coach-body {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--whale-coach-muted, rgba(0, 0, 0, 0.6));
}
.whale-coach-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
}
.whale-coach-esc {
  font-size: 12px;
  color: var(--whale-coach-muted, rgba(0, 0, 0, 0.6));
}
.whale-coach-ok {
  appearance: none;
  border: 0;
  border-radius: 6px;
  padding: 6px 14px;
  background: var(--whale-coach-ring, #1976d2);
  color: var(--whale-coach-on-ring, #ffffff);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.whale-coach-ok:hover { filter: brightness(1.08); }
.whale-coach-ok:focus-visible {
  outline: 2px solid var(--whale-coach-ring, #1976d2);
  outline-offset: 2px;
}
.${COACH_HIGHLIGHT_CLASS} { scroll-margin: 24px; }
@keyframes whale-coach-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .whale-coach-overlay { animation: none; }
}
`;

let activeTimer: ReturnType<typeof setTimeout> | null = null;
let activeElement: HTMLElement | null = null;
let overlay: HTMLDivElement | null = null;
let previousFocus: HTMLElement | null = null;
let detachListeners: (() => void) | null = null;

function ensureStyle(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLE;
  document.head.appendChild(style);
}

/** The element a target currently resolves to, or `null` when not rendered. */
export function findCoachTarget(target: CoachTarget): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  for (const selector of SELECTORS[target]) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) return el;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Lay the cut-out over the control and the callout beside it (also on resize / scroll). */
function positionSpotlight(): void {
  if (!overlay || !activeElement) return;
  if (!activeElement.isConnected) {
    // The control went away (view switch, dialog closed…) — nothing left to point at.
    clearCoachHighlight();
    return;
  }
  const hole = overlay.querySelector<HTMLElement>('.whale-coach-hole');
  const callout = overlay.querySelector<HTMLElement>('.whale-coach-callout');
  if (!hole || !callout) return;

  const rect = activeElement.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = rect.width + HOLE_PADDING * 2;
  const height = rect.height + HOLE_PADDING * 2;
  const left = clamp(
    rect.left - HOLE_PADDING,
    VIEWPORT_MARGIN,
    Math.max(VIEWPORT_MARGIN, viewportWidth - VIEWPORT_MARGIN - width),
  );
  const top = clamp(
    rect.top - HOLE_PADDING,
    VIEWPORT_MARGIN,
    Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - height),
  );
  hole.style.left = `${left}px`;
  hole.style.top = `${top}px`;
  hole.style.width = `${width}px`;
  hole.style.height = `${height}px`;

  // Below the control when it fits, above it when below does not fit but
  // above has more room (a zero height means it could not be measured yet).
  const calloutWidth = callout.offsetWidth || CALLOUT_WIDTH;
  const calloutHeight = callout.offsetHeight;
  const spaceBelow = viewportHeight - (top + height) - VIEWPORT_MARGIN;
  const spaceAbove = top - VIEWPORT_MARGIN;
  const placement =
    calloutHeight > 0 && spaceBelow < calloutHeight + CALLOUT_GAP && spaceAbove > spaceBelow
      ? 'above'
      : 'below';
  callout.dataset.placement = placement;
  const wantedTop = placement === 'below' ? top + height + CALLOUT_GAP : top - CALLOUT_GAP - calloutHeight;
  callout.style.top = `${clamp(
    wantedTop,
    VIEWPORT_MARGIN,
    Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - calloutHeight),
  )}px`;
  const calloutLeft = clamp(
    left + width / 2 - calloutWidth / 2,
    VIEWPORT_MARGIN,
    Math.max(VIEWPORT_MARGIN, viewportWidth - VIEWPORT_MARGIN - calloutWidth),
  );
  callout.style.left = `${calloutLeft}px`;
  callout.style.setProperty(
    '--caret-x',
    `${clamp(left + width / 2 - calloutLeft, 20, Math.max(20, calloutWidth - 20))}px`,
  );
}

function buildOverlay(options: CoachCallout): HTMLDivElement {
  const root = document.createElement('div');
  root.id = COACH_OVERLAY_ID;
  root.className = 'whale-coach-overlay';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  if (options.title) root.setAttribute('aria-label', options.title);

  const hole = document.createElement('div');
  hole.className = 'whale-coach-hole';
  root.appendChild(hole);

  const callout = document.createElement('div');
  callout.className = 'whale-coach-callout';
  callout.addEventListener('click', (event) => event.stopPropagation());
  if (options.title) {
    const title = document.createElement('div');
    title.className = 'whale-coach-title';
    title.textContent = options.title;
    callout.appendChild(title);
  }
  if (options.body) {
    const body = document.createElement('div');
    body.className = 'whale-coach-body';
    body.textContent = options.body;
    callout.appendChild(body);
  }
  const actions = document.createElement('div');
  actions.className = 'whale-coach-actions';
  if (options.closeHint) {
    const hint = document.createElement('span');
    hint.className = 'whale-coach-esc';
    hint.textContent = options.closeHint;
    actions.appendChild(hint);
  }
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'whale-coach-ok';
  ok.textContent = options.dismissLabel ?? 'OK';
  actions.appendChild(ok);
  callout.appendChild(actions);
  root.appendChild(callout);
  return root;
}

/** Close the running spotlight (also used when a new one starts). */
export function clearCoachHighlight(): void {
  if (activeTimer) clearTimeout(activeTimer);
  activeTimer = null;
  if (detachListeners) detachListeners();
  detachListeners = null;
  overlay?.remove();
  overlay = null;
  if (activeElement) activeElement.classList.remove(COACH_HIGHLIGHT_CLASS);
  activeElement = null;
  if (previousFocus) {
    const target = previousFocus;
    previousFocus = null;
    if (target.isConnected) target.focus?.({ preventScroll: true });
  }
}

/**
 * Spotlight `target` until dismissed (or for `durationMs`). Returns the
 * highlighted element so a caller can tell "nothing to point at" (null)
 * from success.
 */
export function highlightCoachTarget(
  target: CoachTarget,
  options: CoachHighlightOptions = {},
): HTMLElement | null {
  const el = findCoachTarget(target);
  if (!el) return null;
  clearCoachHighlight();
  ensureStyle();
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  el.classList.add(COACH_HIGHLIGHT_CLASS);
  activeElement = el;
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const root = buildOverlay(options);
  document.body.appendChild(root);
  overlay = root;
  positionSpotlight();

  const close = (): void => clearCoachHighlight();
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    // Capture phase: the page underneath must not also react to this Esc.
    event.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKey, true);
  root.addEventListener('click', close);
  document.addEventListener('scroll', positionSpotlight, true);
  window.addEventListener('resize', positionSpotlight);
  // The callout swallows bubbled clicks (so selecting its text does not
  // dismiss anything), which would also swallow the button's — wire the
  // button itself, or "Got it" is a dead control in a real browser.
  const okButton = root.querySelector<HTMLButtonElement>('.whale-coach-ok');
  okButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
  });
  detachListeners = () => {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('scroll', positionSpotlight, true);
    window.removeEventListener('resize', positionSpotlight);
  };

  okButton?.focus({ preventScroll: true });
  if (options.durationMs && options.durationMs > 0) {
    activeTimer = setTimeout(close, options.durationMs);
  }
  return el;
}

/**
 * `available` tracks whether `target` is currently rendered (re-evaluated
 * when `target` changes, after the commit) so callers can hide a "Show me"
 * affordance instead of offering a no-op. `highlight` is stable per target
 * and reads the latest `callout` when invoked.
 */
export function useCoachHighlight(
  target: CoachTarget | null,
  callout?: CoachCallout,
): {
  available: boolean;
  highlight: () => HTMLElement | null;
} {
  const [available, setAvailable] = useState(false);
  const latestCallout = useRef(callout);
  useLayoutEffect(() => {
    latestCallout.current = callout;
  });
  useLayoutEffect(() => {
    setAvailable(target ? findCoachTarget(target) !== null : false);
  }, [target]);
  const highlight = useCallback(
    () => (target ? highlightCoachTarget(target, latestCallout.current) : null),
    [target],
  );
  return { available, highlight };
}
