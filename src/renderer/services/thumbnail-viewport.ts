/** Virtualizers clip their children inside a nested scrollport, so expanding
 * the document observer's rootMargin cannot reach the overscan rows. Track
 * just the mounted cells of each list or grid, in one read phase per commit. */
type Callback = (visible: boolean, prefetch: boolean) => void;
type Priority = 'visible' | 'ahead' | 'outside';
interface Cell {
  notify: Callback;
  priority?: Priority;
}

const ports = new WeakMap<HTMLElement, ReturnType<typeof createPort>>();

function createPort(root: HTMLElement) {
  const cells = new Map<Element, Cell>();
  let lastTop = root.scrollTop;
  let height = root.clientHeight;
  let direction = 0;
  let scheduled = false;
  let settle: number | undefined;

  function measure(): void {
    scheduled = false;
    if (!cells.size || settle !== undefined) return;
    const bounds = root.getBoundingClientRect();
    const ready: Cell[] = [];
    const ahead: Cell[] = [];
    for (const [element, cell] of cells) {
      const box = element.getBoundingClientRect();
      const inView = box.bottom > bounds.top && box.top < bounds.bottom &&
        box.bottom > box.top && bounds.bottom > bounds.top;
      const next = direction > 0
        ? box.top >= bounds.bottom && box.top < bounds.bottom + 200
        : direction < 0 && box.bottom <= bounds.top && box.bottom > bounds.top - 200;
      const priority = inView ? 'visible' : next ? 'ahead' : 'outside';
      if (priority === cell.priority) continue;
      cell.priority = priority;
      if (inView) ready.push(cell);
      else if (next) ahead.push(cell);
      else cell.notify(false, false);
    }
    for (const cell of ready) cell.notify(true, false);
    if (direction < 0) ahead.reverse();
    for (const cell of ahead) cell.notify(true, true);
  }

  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(measure);
  }

  function scroll(): void {
    const top = root.scrollTop;
    const delta = top - lastTop;
    if (delta === 0) return;
    lastTop = top;
    direction = Math.sign(delta);
    // Coalesce large jumps until the scroll position holds for a frame.
    if (Math.abs(delta) >= height / 2) {
      if (settle === undefined) {
        for (const cell of cells.values()) {
          cell.priority = 'outside';
          cell.notify(false, false);
        }
      }
      if (settle !== undefined) cancelAnimationFrame(settle);
      settle = requestAnimationFrame(() => {
        settle = undefined;
        // Catch movement between the scroll event and this frame, even
        // when the browser ends up coalescing the next scroll event.
        if (root.scrollTop !== lastTop) {
          scroll();
          return;
        }
        schedule();
      });
    } else {
      if (settle !== undefined) cancelAnimationFrame(settle);
      settle = undefined;
      schedule();
    }
  }

  root.addEventListener('scroll', scroll, { passive: true });
  // Reading clientHeight during every scroll can force a synchronous
  // layout after virtual rows change. The scrollport is already observed.
  const resize = new ResizeObserver(() => {
    height = root.clientHeight;
    schedule();
  });
  resize.observe(root);
  return (el: Element, notify: Callback) => {
    const cell: Cell = { notify };
    cells.set(el, cell);
    schedule();
    return () => {
      if (cells.get(el) !== cell) return;
      cells.delete(el);
      if (cells.size) return;
      // On a large jump all old cells detach before their replacements mount.
      queueMicrotask(() => {
        if (cells.size || !ports.has(root)) return;
        if (settle !== undefined) cancelAnimationFrame(settle);
        root.removeEventListener('scroll', scroll);
        resize.disconnect();
        ports.delete(root);
      });
    };
  };
}

export function trackThumbnail(root: HTMLElement, el: Element, notify: Callback): () => void {
  let observe = ports.get(root);
  if (!observe) {
    observe = createPort(root);
    ports.set(root, observe);
  }
  return observe(el, notify);
}
