import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Stack, Typography } from '@mui/material';

import type { SidecarIssue } from '../../../shared/ipc-types';
import { useConfirm } from '-/components/ConfirmDialogProvider';

export type RecoverableSidecarIssue = Exclude<SidecarIssue, { kind: 'unreadable' }>;

/** Persistent sidecar health warning, exported for focused component tests. */
export function SidecarIssuesAlert({
  issues,
  readOnly,
  onNavigate,
  onRecover,
}: {
  issues: SidecarIssue[];
  readOnly: boolean;
  onNavigate: (dirPath: string) => void;
  onRecover: (issue: RecoverableSidecarIssue) => Promise<void>;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [pending, setPending] = useState(false);
  if (issues.length === 0) return null;
  const failures = issues.filter((issue) => issue.kind !== 'ownership');
  const ownership = issues.filter((issue) => issue.kind === 'ownership');
  const review = async (issue: RecoverableSidecarIssue) => {
    if (pending) return;
    setPending(true);
    try {
      const approved = await confirm(issue.kind === 'ownership' ? {
        title: t('sidecarOwnershipTitle', { targetName: issue.targetName }),
        message: t('sidecarOwnershipMessage', {
          dirPath: issue.dirPath,
          sourceName: issue.sourceName,
          targetName: issue.targetName,
          tags: issue.tags.join(', ') || t('noTagsYet'),
        }),
        confirmLabel: t('sidecarOwnershipMerge'),
      } : {
        title: t('sidecarRecoverTitle'),
        message: t('sidecarRecoverMessage', { dirPath: issue.dirPath }),
        confirmLabel: t('sidecarRecoverAction'),
        danger: true,
      });
      if (approved) await onRecover(issue);
    } finally {
      setPending(false);
    }
  };
  return (
    <Alert
      severity="warning"
      sx={{ borderRadius: 0, maxHeight: '35%', overflowY: 'auto', overflowWrap: 'anywhere' }}
      data-testid="sidecar-issues-warning"
    >
      <Stack spacing={0.5}>
        {ownership.length > 0 && (
          <Typography variant="subtitle2">{t('sidecarOwnershipWarning')}</Typography>
        )}
        {ownership.map((issue) => {
          const blocked = issue.blocked || !issue.targetName;
          return (
            <Stack key={JSON.stringify([issue.dirPath, issue.sourceName])} spacing={0.25}>
              <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
                <Button
                  size="small"
                  color="inherit"
                  onClick={() => onNavigate(issue.dirPath)}
                  sx={{ justifyContent: 'flex-start', textTransform: 'none' }}
                >
                  {issue.dirPath}
                </Button>
                <Typography variant="body2">
                  {blocked
                    ? t('sidecarOwnershipBlocked', { sourceName: issue.sourceName })
                    : t('sidecarOwnershipCandidate', {
                        sourceName: issue.sourceName, targetName: issue.targetName,
                      })}
                </Typography>
                {readOnly || issue.readOnly ? (
                  <Typography variant="caption">{t('readOnly')}</Typography>
                ) : !blocked && (
                  <Button
                    size="small"
                    color="inherit"
                    variant="outlined"
                    disabled={pending}
                    onClick={() => review(issue)}
                  >
                    {t('sidecarOwnershipReview')}
                  </Button>
                )}
              </Stack>
              {issue.tags.length > 0 && (
                <Typography variant="caption" sx={{ px: 0.75 }}>
                  {issue.tags.join(' · ')}
                </Typography>
              )}
            </Stack>
          );
        })}
        {failures.length > 0 && (
          <Typography variant="body2">
            {t('sidecarIssuesWarning', { count: failures.length })}
          </Typography>
        )}
        {failures.map((issue) => (
          <Stack
            key={`${issue.dirPath}:${issue.kind}`}
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1}
            sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
          >
            <Button
              size="small"
              color="inherit"
              onClick={() => onNavigate(issue.dirPath)}
              sx={{ justifyContent: 'flex-start', overflowWrap: 'anywhere' }}
            >
              {issue.dirPath}
            </Button>
            {issue.kind === 'corrupt' && !readOnly ? (
              <Button
                size="small"
                color="inherit"
                disabled={pending}
                onClick={() => review(issue)}
              >
                {t('sidecarRecoverAction')}
              </Button>
            ) : null}
          </Stack>
        ))}
      </Stack>
    </Alert>
  );
}
