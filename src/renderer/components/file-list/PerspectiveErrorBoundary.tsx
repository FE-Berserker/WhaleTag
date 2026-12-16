import { useCallback, useState, type ReactNode } from 'react';
import { Alert, Box, Button } from '@mui/material';
import { useTranslation } from 'react-i18next';

import ErrorBoundary from '../ErrorBoundary';

interface PerspectiveErrorBoundaryProps {
  children: ReactNode;
  /** Changes whenever the hosted view is switched — that alone must recover. */
  viewKey: string;
  /** Offered as the way out when the view itself cannot be trusted. */
  onBack?: () => void;
  /**
   * Retry for hosts whose view is a `React.lazy` component: a rejected
   * chunk import is cached on the lazy type, so re-rendering is not enough —
   * the host must create a fresh lazy (docs/09, lazy chunk recovery). Omit
   * to retry by re-rendering the same children.
   */
  onRetry?: () => void;
}

/**
 * Local boundary for a file perspective (calendar, gantt, kanban, mapique,
 * knowledge graph, …).
 *
 * These views sit on top of third-party rendering libraries (ECharts, leaflet,
 * @xyflow) fed by whatever the index holds; a single odd entry can make one of
 * them throw during render. Without a boundary here the error climbs to the
 * root one and the whole window turns into the "Something went wrong" screen —
 * the user loses the tree, the tabs and the extension panel over a chart.
 *
 * Recovery is local: switching views (`viewKey`) clears the failure, "Retry"
 * re-renders the same view, "Back to list" leaves it. The file list, the tree
 * and every other part of the window are untouched.
 */
export default function PerspectiveErrorBoundary({
  children,
  viewKey,
  onBack,
  onRetry,
}: PerspectiveErrorBoundaryProps) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    if (onRetry) onRetry();
    else setAttempt((n) => n + 1);
  }, [onRetry]);

  return (
    <ErrorBoundary
      resetKey={`${viewKey}#${attempt}`}
      fallback={
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 3,
            overflow: 'auto',
          }}
        >
          <Alert
            severity="error"
            data-testid="perspective-error"
            action={
              <>
                <Button color="inherit" size="small" onClick={retry}>
                  {t('retry')}
                </Button>
                {onBack ? (
                  <Button color="inherit" size="small" onClick={onBack}>
                    {t('backToList')}
                  </Button>
                ) : null}
              </>
            }
          >
            {t('perspectiveCrashed')}
          </Alert>
        </Box>
      }
    >
      {children}
    </ErrorBoundary>
  );
}
