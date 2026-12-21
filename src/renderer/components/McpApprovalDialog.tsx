import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Typography,
} from '@mui/material';
import GppMaybeIcon from '@mui/icons-material/GppMaybe';

import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import type {
  McpApprovalRequest,
  McpApprovalSettlement,
} from '../../shared/mcp-types';

/** Merge a possibly stale IPC snapshot without resurrecting settled requests. */
function mergePendingRequests(
  previous: McpApprovalRequest[],
  pending: McpApprovalRequest[],
  settled: ReadonlyMap<string, McpApprovalSettlement['reason']>
): McpApprovalRequest[] {
  const seen = new Set(previous.map((request) => request.reqId));
  return [...previous, ...pending.filter((request) => !seen.has(request.reqId))]
    .filter((request) => !settled.has(request.reqId));
}

/**
 * Write-operation approval for the local MCP server (docs/21). When an
 * external AI client calls a tool that still needs approval (delete / add
 * location), main presents a native system notification and pushes
 * `mcp:approvalRequest` here. The tool call remains blocked until either
 * notification actions, its optional detail window, or this dialog answers. Fail-closed: timeout / no dialog / deny all count as denial
 * on the main side, so this component only ever sends explicit answers.
 *
 * Mounted once in MainLayout. On mount it also pulls the pending queue so a
 * window reload mid-approval can still answer (requests auto-deny after 60s).
 * Answers are confirmed against main before the request leaves the screen: a
 * failed IPC keeps it visible (the client is still blocked) and reports the
 * failure, while `settled: false` means the request expired meanwhile.
 */
export default function McpApprovalDialog() {
  const { t } = useTranslation();
  const [requests, setRequests] = useState<McpApprovalRequest[]>([]);
  const [answering, setAnswering] = useState<string | null>(null);
  const inFlightAnswers = useRef(
    new Map<string, { settledByEvent: boolean }>()
  );
  // Bounded history: either mount or error recovery may return a snapshot
  // captured before a notification/detail answer settled the request.
  const settledRequests = useRef(
    new Map<string, McpApprovalSettlement['reason']>()
  );

  useEffect(() => {
    const unsubscribe = ipcApi.onMcpApprovalRequest((req) => {
      settledRequests.current.delete(req.reqId);
      setRequests((prev) =>
        prev.some((r) => r.reqId === req.reqId) ? prev : [...prev, req]
      );
    });
    const unsubscribeSettled = ipcApi.onMcpApprovalSettled((settlement) => {
      const { reqId, reason } = settlement;
      const inFlight = inFlightAnswers.current.get(reqId);
      // Only an answer from another surface explains a lost IPC race. A
      // timeout/cancellation must still tell the user their click was denied.
      if (inFlight && reason === 'answer') inFlight.settledByEvent = true;
      const history = settledRequests.current;
      history.delete(reqId);
      history.set(reqId, reason);
      if (history.size > 64) {
        const oldest = history.keys().next().value;
        if (oldest) history.delete(oldest);
      }
      setRequests((prev) => prev.filter((r) => r.reqId !== reqId));
    });
    // Adopt any requests that were already pending before this mount.
    void ipcApi
      .mcpPendingApprovals()
      .then((pending) => {
        setRequests((prev) =>
          mergePendingRequests(prev, pending, settledRequests.current)
        );
      })
      .catch((error) => {
        notifyApp(t('operationFailed', { message: errorMessage(error) }));
      });
    return () => {
      unsubscribe();
      unsubscribeSettled();
    };
    // `t` only formats the one-off error notice; re-subscribing on language
    // change would drop a live push.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Drop requests whose expiry passed without a user answer (main auto-denied
  // them) so the dialog can't show a zombie entry, and re-render once a second
  // so the countdown below actually counts down. The count is computed against
  // the current clock at render time (not a state snapshot taken when the
  // component mounted) — otherwise a request arriving a second after mount
  // would briefly read "61s" because the snapshot is stale.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (requests.length === 0) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setTick((n) => n + 1);
      setRequests((prev) => prev.filter((r) => r.expiresAt > at));
    }, 1000);
    return () => clearInterval(timer);
  }, [requests.length]);

  if (requests.length === 0) return null;
  // Oldest request first — a younger push must not jump the queue while an
  // older one is ticking toward its auto-deny.
  const req = [...requests].sort((a, b) => a.expiresAt - b.expiresAt)[0];
  const remainingSeconds =
    req.expiresAt > 0
      ? Math.max(0, Math.ceil((req.expiresAt - Date.now()) / 1000))
      : null;

  const answer = (allowed: boolean) => {
    if (answering) return;
    setAnswering(req.reqId);
    const outcome = { settledByEvent: false };
    inFlightAnswers.current.set(req.reqId, outcome);
    ipcApi
      .mcpResolveApproval(req.reqId, allowed)
      .then((result) => {
        setRequests((prev) => prev.filter((r) => r.reqId !== req.reqId));
        if (!result.settled && !outcome.settledByEvent) {
          // No settlement event accompanied this stale answer, so main already
          // dropped it (usually timeout). A desktop answer is not an expiry.
          notifyApp(t('mcpApproveExpired'));
        }
      })
      .catch((error) => {
        // Keep the request on screen: the client is still blocked, and a
        // silent disappearance would look like a successful answer.
        notifyApp(t('mcpApproveFailed', { message: errorMessage(error) }));
        void ipcApi
          .mcpPendingApprovals()
          .then((pending) => {
            setRequests((prev) =>
              mergePendingRequests(prev, pending, settledRequests.current)
            );
          })
          .catch(() => undefined);
      })
      .finally(() => {
        inFlightAnswers.current.delete(req.reqId);
        setAnswering(null);
      });
  };

  return (
    <Dialog
      open
      maxWidth="sm"
      fullWidth
      aria-labelledby="mcp-approval-dialog-title"
    >
      <DialogTitle id="mcp-approval-dialog-title">
        {t('mcpApproveTitle')}
      </DialogTitle>
      <DialogContent
        sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start', pt: 0 }}
      >
        <GppMaybeIcon color="warning" sx={{ mt: 0.5 }} />
        <div>
          <DialogContentText>
            {t('mcpApproveIntro', { tool: req.tool })}
          </DialogContentText>
          <Typography variant="body2" sx={{ mt: 1.5, fontWeight: 600 }}>
            {req.summary}
          </Typography>
          {req.details.length > 0 ? (
            <Typography
              variant="body2"
              color="text.secondary"
              component="div"
              sx={{
                mt: 0.5,
                fontFamily: 'monospace',
                fontSize: 12,
                wordBreak: 'break-all',
                whiteSpace: 'pre-wrap',
                maxHeight: 220,
                overflowY: 'auto',
              }}
            >
              {req.details.join('\n')}
            </Typography>
          ) : null}
          {remainingSeconds !== null ? (
            <Typography
              variant="caption"
              color="text.secondary"
              component="div"
              sx={{ mt: 1 }}
            >
              {t('mcpApproveExpiresIn', { seconds: remainingSeconds })}
            </Typography>
          ) : null}
        </div>
      </DialogContent>
      <DialogActions>
        {/* autoFocus on Deny: a fast Enter must never mean "allow" — batch
            destructive operations deserve a deliberate confirmation. */}
        <Button
          onClick={() => answer(false)}
          color="inherit"
          autoFocus
          disabled={answering !== null}
        >
          {t('mcpApproveDeny')}
        </Button>
        <Button
          onClick={() => answer(true)}
          variant="contained"
          color="primary"
          disabled={answering !== null}
        >
          {t('mcpApproveAllow')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
