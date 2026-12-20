import { useCallback } from 'react';
import type { TFunction } from 'i18next';

import { ipcApi } from '-/services/ipc-api';
import type { CorruptSidecarIssue } from './SidecarIssuesAlert';
import type { ShowNotice } from './useFileListNotice';

export interface UseSidecarRecoveryOptions {
  refresh: () => Promise<void>;
  showNotice: ShowNotice;
  t: TFunction;
}

/**
 * The "recover" action behind `SidecarIssuesAlert` (P2 FileList split —
 * moved verbatim out of `FileList.tsx`). Every outcome re-reads the
 * authoritative state except a failed write, which must not clear the
 * persistent warning.
 */
export type HandleRecoverSidecar = ReturnType<typeof useSidecarRecovery>;

export function useSidecarRecovery({
  refresh,
  showNotice,
  t,
}: UseSidecarRecoveryOptions) {
  const handleRecoverSidecar = useCallback(
    async (issue: CorruptSidecarIssue) => {
      try {
        const result = await ipcApi.recoverCorruptSidecar({
          dirPath: issue.dirPath,
          expectedSha256: issue.sha256,
        });
        if (result.status === 'recovered') {
          showNotice(t('sidecarRecovered'), 'success', {
            backupPath: result.backupPath,
          });
        } else if (result.status === 'conflict') {
          showNotice(t('sidecarRecoverConflict'), 'warning');
        } else {
          showNotice(t('sidecarRecoverNotCorrupt'), 'info');
        }
        // Success, conflict, and not-corrupt all re-read the authoritative state.
        await refresh();
      } catch (e) {
        // Do not clear or refresh away the persistent warning on a failed write.
        const detail = e instanceof Error ? e.message : String(e);
        showNotice(`${t('sidecarRecoverFailed')} ${detail}`, 'error');
      }
    },
    [refresh, showNotice, t]
  );

  return handleRecoverSidecar;
}
