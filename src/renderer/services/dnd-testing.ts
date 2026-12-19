// react-dnd re-exports neither type; both come from the core it is built on.
import type { Backend, DragDropManager } from 'dnd-core';
export type { DragDropManager };

/** What the registry keeps of the sources and targets registered under it. */
interface RegistryMaps {
  dragSources: Map<string, unknown>;
  dropTargets: Map<string, unknown>;
}

/**
 * A drag-and-drop backend that moves nothing. It hands the test the manager,
 * which is driven by hand — begin a drag on a registered source, hover a
 * target, drop, end — where the real backends read pointer positions. No
 * coordinates are involved: a hovered target counts as under the pointer,
 * whatever jsdom says about its layout.
 */
export class DrivenBackend implements Backend {
  readonly manager: DragDropManager;
  /** The backend of the provider mounted last, to drive its drags from. */
  static last: DrivenBackend | null = null;

  constructor(manager: DragDropManager) {
    this.manager = manager;
    DrivenBackend.last = this;
  }

  profile(): Record<string, number> {
    return {};
  }

  setup(): void {}

  teardown(): void {}

  connectDragSource(): () => void {
    return () => undefined;
  }

  connectDragPreview(): () => void {
    return () => undefined;
  }

  connectDropTarget(): () => void {
    return () => undefined;
  }
}

/** The backend for a test's `DndProvider`. */
export const drivenBackend = (manager: DragDropManager): Backend => new DrivenBackend(manager);

export interface DrivenDrag {
  /** What is being dragged. */
  item: () => unknown;
  /** Whether the hovered target takes it. */
  accepted: () => boolean;
  drop: () => void;
  end: () => void;
}

function registryOf(manager: DragDropManager): RegistryMaps {
  return manager.getRegistry() as unknown as RegistryMaps;
}

/**
 * Begins dragging one registered source — the last one by default — and
 * hovers the last registered target with it (the one rendered last, so the
 * innermost of nested targets). Null when there is no source to drag.
 */
export function beginDrag(manager: DragDropManager, sourceAt = -1): DrivenDrag | null {
  const registry = registryOf(manager);
  const sources = [...registry.dragSources.keys()];
  const sourceId = sources[sourceAt < 0 ? sources.length + sourceAt : sourceAt];
  if (sourceId === undefined) return null;
  const actions = manager.getActions();
  actions.beginDrag([sourceId]);
  const hover = (): void => {
    const targets = [...registryOf(manager).dropTargets.keys()];
    if (targets.length > 0) actions.hover([targets[targets.length - 1]]);
  };
  hover();
  return {
    item: () => manager.getMonitor().getItem(),
    accepted: () =>
      [...registryOf(manager).dropTargets.keys()].some((id) =>
        manager.getMonitor().canDropOnTarget(id)
      ),
    drop: () => actions.drop(),
    end: () => actions.endDrag(),
  };
}
