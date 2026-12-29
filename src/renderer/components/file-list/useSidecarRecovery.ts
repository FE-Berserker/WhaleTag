import { useCallback } from 'react';
import type { TFunction } from 'i18next';

import { ipcApi } from '-/services/ipc-api';
import type { RecoverableSidecarIssue } from './SidecarIssuesAlert';
import type { ShowNotice } from './useFileListNotice';

export interface UseSidecarRecoveryOptions {
  refresh: () => Promise<void>;
  workflowValues: string[];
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
  workflowValues,
  showNotice,
  t,
}: UseSidecarRecoveryOptions) {
  const handleRecoverSidecar = useCallback(
    async (issue: RecoverableSidecarIssue) => {
      try {
        if (issue.kind === 'ownership') {
          if (issue.blocked || issue.readOnly || !issue.targetName) return;
          const result = await ipcApi.resolveSidecarOwnership({
            dirPath: issue.dirPath,
            sourceName: issue.sourceName,
            targetName: issue.targetName,
            token: issue.token,
            workflowValues,
          });
          if (result.status === 'resolved') {
            showNotice(t('sidecarOwnershipResolved'), 'success', { backupPath: result.backupPath });
          } else {
            showNotice(t('sidecarOwnershipConflict'), 'warning');
          }
        } else {
          const result = await ipcApi.recoverCorruptSidecar({
            dirPath: issue.dirPath,
            expectedSha256: issue.sha256,
          });
          if (result.status === 'recovered') {
            showNotice(t('sidecarRecovered'), 'success', { backupPath: result.backupPath });
          } else if (result.status === 'conflict') {
            showNotice(t('sidecarRecoverConflict'), 'warning');
          } else {
            showNotice(t('sidecarRecoverNotCorrupt'), 'info');
          }
        }
      } catch (e) {
        // Do not clear or refresh away the persistent warning on a failed write.
        const detail = e instanceof Error ? e.message : String(e);
        const message = issue.kind === 'ownership' ? t('sidecarOwnershipFailed') : t('sidecarRecoverFailed');
        showNotice(`${message} ${detail}`, 'error');
        return;
      }
      // The actual directory refresh handles listing errors in its own UI.
      await refresh();
    },
    [refresh, showNotice, t, workflowValues]
  );

  return handleRecoverSidecar;
}
