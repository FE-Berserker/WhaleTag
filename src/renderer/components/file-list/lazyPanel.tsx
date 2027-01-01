import {
  lazy,
  Suspense,
  useState,
  type Attributes,
  type ComponentType,
  type PropsWithRef,
} from 'react';
import { CircularProgress } from '@mui/material';
import PerspectiveErrorBoundary from './PerspectiveErrorBoundary';

/** Keep an optional panel's loading and failure states inside its own slot. */
export function lazyPanel<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>
) {
  type PanelProps = Attributes & PropsWithRef<P>;

  function Content(props: PanelProps) {
    // Retry remounts Content, discarding React.lazy's cached rejection.
    // The inner Suspense keeps this lazy type stable during the initial load.
    const [Panel] = useState(() => lazy(load));
    return (
      <Suspense fallback={<CircularProgress size={20} />}>
        <Panel {...props} />
      </Suspense>
    );
  }

  return function DeferredPanel(props: PanelProps) {
    return (
      <PerspectiveErrorBoundary viewKey="panel">
        <Content {...props} />
      </PerspectiveErrorBoundary>
    );
  };
}
