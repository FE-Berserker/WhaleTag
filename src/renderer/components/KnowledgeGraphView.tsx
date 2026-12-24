import { lazy, Suspense, useState } from 'react';
import { Alert, Box, Button } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { FileCellData } from './file-cell';
import { KnowledgeNetworkView } from './knowledge-graph/KnowledgeNetworkView';
import LoadingOverlay from './perspective/LoadingOverlay';

const KnowledgeGraphLegacyView = lazy(() =>
  import('./KnowledgeGraphLegacyView').then((module) => ({ default: module.KnowledgeGraphLegacyView }))
);

const ENGINE_KEY = 'whale.kg.engine';

interface KnowledgeGraphViewProps {
  data: FileCellData;
}

function initialEngine(): 'network' | 'legacy' {
  try {
    return window.localStorage.getItem(ENGINE_KEY) === 'legacy' ? 'legacy' : 'network';
  } catch {
    return 'network';
  }
}

/** A one-click rollback remains available while the new explorer is validated. */
export default function KnowledgeGraphView({ data }: KnowledgeGraphViewProps) {
  const { t } = useTranslation();
  const [engine, setEngine] = useState<'network' | 'legacy'>(initialEngine);

  const chooseEngine = (next: 'network' | 'legacy') => {
    try {
      window.localStorage.setItem(ENGINE_KEY, next);
    } catch {
      // The in-memory switch still works when storage is unavailable.
    }
    setEngine(next);
  };

  if (engine === 'network') {
    return <KnowledgeNetworkView data={data} onUseLegacy={() => chooseEngine('legacy')} />;
  }

  return (
    <Box sx={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Alert
        severity="info"
        variant="outlined"
        square
        action={<Button size="small" data-testid="kgUseNetwork" onClick={() => chooseEngine('network')}>{t('kgUseNetwork')}</Button>}
      >
        {t('kgLegacyActive')}
      </Alert>
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Suspense fallback={<LoadingOverlay label={t('loading')} />}>
          <KnowledgeGraphLegacyView data={data} />
        </Suspense>
      </Box>
    </Box>
  );
}
