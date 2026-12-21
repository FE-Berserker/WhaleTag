import { randomUUID } from 'crypto';
import type {
  McpApprovalRequest,
  McpApprovalSettlement,
} from '../../shared/mcp-types';

/**
 * Approval gate for the MCP tools that still need one: whale_delete_files
 * and whale_add_location must be approved by the user in a system
 * notification or the in-app dialog before they run. Every other file
 * operation (rename / move / copy / zip / create) is approval-free — it never destroys
 * data and stays fenced to configured locations (see mcp-tools.ts).
 *
 * Fail-closed by design: the request auto-DENIES when no approval surface can
 * show the request, when the user doesn't answer within APPROVAL_TIMEOUT_MS,
 * or when the queue is full.
 *
 * One request at a time (FIFO): each approval surface shows a single request,
 * so a second request would otherwise sit unseen while its 60 s clock ran down
 * and then auto-deny for a request the user never saw. Only the head of the
 * queue is broadcast and timed; the next request starts its clock when shown.
 */

export const APPROVAL_TIMEOUT_MS = 60_000;

/**
 * Hard cap on outstanding requests. A client that fires mutating calls in a
 * loop must not grow an unbounded queue (each entry holds a promise and a
 * timer); beyond the cap requests fail closed immediately.
 */
export const MAX_PENDING_APPROVALS = 8;

/** Injected by mcp-server.ts at init: broadcast to every live app window. */
let broadcast: ((req: McpApprovalRequest) => void) | null = null;
/** Native system toast; selecting its body may open the detail window. */
let present:
  | ((
      req: McpApprovalRequest,
      onAnswer: (reqId: string, allowed?: boolean) => void
    ) => void)
  | null = null;
let canPresent: () => boolean = () => false;
let dismiss: ((reqId: string) => void) | null = null;
/** Remove the in-app copy when a notification or detail window answers. */
let notifySettled: ((settlement: McpApprovalSettlement) => void) | null = null;
/** Injected by mcp-server.ts: is the in-app approval surface available? */
let hasWindows: () => boolean = () => false;

export function bindApprovalTransport(opts: {
  broadcast: (req: McpApprovalRequest) => void;
  hasWindows: () => boolean;
  present?: (
    req: McpApprovalRequest,
    onAnswer: (reqId: string, allowed?: boolean) => void
  ) => void;
  canPresent?: () => boolean;
  dismiss?: (reqId: string) => void;
  notifySettled?: (settlement: McpApprovalSettlement) => void;
}): void {
  broadcast = opts.broadcast;
  hasWindows = opts.hasWindows;
  present = opts.present ?? null;
  canPresent = opts.canPresent ?? (() => Boolean(opts.present));
  dismiss = opts.dismiss ?? null;
  notifySettled = opts.notifySettled ?? null;
}

interface PendingApproval {
  req: McpApprovalRequest;
  resolve: (allowed: boolean) => void;
  /** Per-request timeout; the clock only starts when the entry is shown. */
  timeoutMs: number;
  timer: NodeJS.Timeout | null;
}

/** FIFO: `queue[0]` is the request currently on screen (if any). */
const queue: PendingApproval[] = [];

/** Check without allowing an unavailable OS notification API to break reads. */
function notificationAvailable(): boolean {
  try {
    return present !== null && canPresent();
  } catch {
    return false;
  }
}

/** Put a queued entry on screen: stamp its expiry, start its clock, push it. */
function activate(entry: PendingApproval): void {
  entry.req.expiresAt = Date.now() + entry.timeoutMs;
  entry.timer = setTimeout(
    () => settle(entry, false, 'timeout'),
    entry.timeoutMs
  );
  try {
    if (notificationAvailable()) {
      present?.(entry.req, (reqId, allowed) =>
        resolveApproval(reqId, allowed === true)
      );
    }
    // A test double may close the window synchronously. Do not broadcast a
    // request which that close already denied.
    if (queue[0] !== entry) return;
    broadcast?.(entry.req);
  } catch (error) {
    // A destroyed window can throw on send or creation; fail closed instead
    // of leaving a request that no approval surface will ever show.
    console.error('[mcp] approval presentation failed:', error);
    settle(entry, false, 'cancelled');
  }
}

/** Dismiss every visible copy without changing the user's explicit answer. */
function closePresented(
  reqId: string,
  reason: McpApprovalSettlement['reason']
): void {
  try {
    dismiss?.(reqId);
  } catch (error) {
    console.error('[mcp] approval window dismissal failed:', error);
  }
  try {
    notifySettled?.({ reqId, reason });
  } catch (error) {
    console.error('[mcp] approval settlement broadcast failed:', error);
  }
}

/**
 * Resolve one request and, if it was the visible head, show the next one.
 * Idempotent: a second answer for the same entry is a no-op because the entry
 * is no longer in the queue.
 */
function settle(
  entry: PendingApproval,
  allowed: boolean,
  reason: McpApprovalSettlement['reason'] = 'answer'
): void {
  const index = queue.indexOf(entry);
  if (index === -1) return;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  queue.splice(index, 1);
  if (index === 0) closePresented(entry.req.reqId, reason);
  entry.resolve(allowed);
  if (index === 0) {
    const next = queue[0];
    if (next) activate(next);
  }
}

/** The request currently on screen (what the renderer dialog should show). */
export function pendingApprovals(): McpApprovalRequest[] {
  return queue.length > 0 ? [queue[0].req] : [];
}

/**
 * Ask the user to allow a write operation. Resolves true only on an explicit
 * allow from a live dialog. Any other outcome resolves false. `timeoutMs`
 * overrides APPROVAL_TIMEOUT_MS (tests use a short one).
 */
export function requestApproval(args: {
  tool: string;
  summary: string;
  details: string[];
  timeoutMs?: number;
}): Promise<boolean> {
  if (!broadcast || (!hasWindows() && !notificationAvailable())) {
    return Promise.resolve(false);
  }
  if (queue.length >= MAX_PENDING_APPROVALS) {
    console.warn(
      `[mcp] approval queue full (${MAX_PENDING_APPROVALS}); denying ${args.tool}`
    );
    return Promise.resolve(false);
  }
  const req: McpApprovalRequest = {
    reqId: randomUUID(),
    tool: args.tool,
    summary: args.summary,
    details: args.details,
    // Stamped by activate() — a queued request must not burn its clock while
    // another dialog is on screen.
    expiresAt: 0,
  };
  return new Promise<boolean>((resolve) => {
    const entry: PendingApproval = {
      req,
      resolve,
      timeoutMs: args.timeoutMs ?? APPROVAL_TIMEOUT_MS,
      timer: null,
    };
    queue.push(entry);
    if (queue.length === 1) activate(entry);
  });
}

/**
 * Renderer answered (mcp:resolveApproval IPC). Only the visible head can be
 * answered; an unknown or already-settled reqId is a no-op.
 */
export function resolveApproval(reqId: string, allowed: boolean): boolean {
  const entry = queue[0];
  if (!entry || entry.req.reqId !== reqId) return false;
  settle(entry, allowed);
  return true;
}

/**
 * Deny everything still pending (window closed / server stopping). Drops the
 * whole queue without activating the next entry — quitting must not pop a
 * fresh dialog on the way out.
 */
export function denyAllPending(): void {
  const all = queue.splice(0, queue.length);
  if (all[0]) closePresented(all[0].req.reqId, 'cancelled');
  for (const entry of all) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.resolve(false);
  }
}
