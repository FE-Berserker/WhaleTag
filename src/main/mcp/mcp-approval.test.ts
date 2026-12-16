import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import type {
  McpApprovalRequest,
  McpApprovalSettlement,
} from '../../shared/mcp-types';
import {
  APPROVAL_TIMEOUT_MS,
  MAX_PENDING_APPROVALS,
  bindApprovalTransport,
  requestApproval,
  resolveApproval,
  denyAllPending,
  pendingApprovals,
} from './mcp-approval';

/**
 * Pure-logic tests for the MCP write-op approval gate. The gate is
 * fail-closed: only an explicit allow from a live dialog lets an operation
 * through — timeout, no-window, and denial all count as denial. Only one
 * request is on screen at a time; a queued request's clock starts when it is
 * shown, never while another dialog is up.
 */

function bind(broadcast: ((req: McpApprovalRequest) => void) | null, windows = true) {
  bindApprovalTransport({
    broadcast: broadcast ?? (() => undefined),
    hasWindows: () => windows,
  });
}

const tick = () => new Promise((r) => setImmediate(r));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('mcp approval gate', () => {
  beforeEach(() => {
    // Deny (and thereby clear) anything left over from a previous case.
    denyAllPending();
    bind(null);
  });

  it('denies immediately when no window can show the dialog', async () => {
    bind(null, false);
    const allowed = await requestApproval({
      tool: 'whale_move_files',
      summary: 'Move 1 item',
      details: ['a.txt'],
    });
    assert.equal(allowed, false);
    assert.equal(pendingApprovals().length, 0);
  });

  it('uses the desktop presenter even when no app window exists', async () => {
    const seen: string[] = [];
    bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => false,
      present: (req) => seen.push(req.reqId),
    });
    const promise = requestApproval({
      tool: 'whale_delete_files',
      summary: 'Delete with the main window closed',
      details: ['a.txt'],
    });
    await tick();
    assert.equal(seen.length, 1);
    resolveApproval(seen[0], true);
    assert.equal(await promise, true);
  });

  it('uses an in-app window when native notifications are unsupported', async () => {
    const seen: string[] = [];
    let nativeAttempts = 0;
    bindApprovalTransport({
      broadcast: (req) => seen.push(req.reqId),
      hasWindows: () => true,
      canPresent: () => false,
      present: () => {
        nativeAttempts += 1;
      },
    });
    const promise = requestApproval({
      tool: 'whale_delete_files',
      summary: 'In-app fallback',
      details: ['a.txt'],
    });
    await tick();
    assert.equal(nativeAttempts, 0);
    resolveApproval(seen[0], true);
    assert.equal(await promise, true);
  });

  it('denies immediately when neither notifications nor an app window exist', async () => {
    bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => false,
      canPresent: () => false,
      present: () => assert.fail('unsupported native presenter called'),
    });
    assert.equal(
      await requestApproval({
        tool: 'whale_delete_files',
        summary: 'No approval surface',
        details: ['a.txt'],
      }),
      false
    );
  });

  it('accepts an explicit allow delivered by a native notification action', async () => {
    bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => false,
      canPresent: () => true,
      present: (req, onAnswer) => onAnswer(req.reqId, true),
    });
    assert.equal(
      await requestApproval({
        tool: 'whale_delete_files',
        summary: 'Native allow action',
        details: ['a.txt'],
      }),
      true
    );
  });

  it('broadcasts the request and resolves on explicit allow', async () => {
    const seen: { reqId: string; tool: string }[] = [];
    bind((req) => seen.push({ reqId: req.reqId, tool: req.tool }));
    const promise = requestApproval({
      tool: 'whale_delete_files',
      summary: 'Delete 2 items (to recycle bin)',
      details: ['a.txt', 'b.txt'],
    });
    await tick();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].tool, 'whale_delete_files');
    assert.equal(pendingApprovals().length, 1);
    // The visible request's expiry is stamped when it is shown.
    assert.ok(pendingApprovals()[0].expiresAt > Date.now());
    assert.ok(pendingApprovals()[0].expiresAt <= Date.now() + APPROVAL_TIMEOUT_MS);
    resolveApproval(seen[0].reqId, true);
    assert.equal(await promise, true);
    assert.equal(pendingApprovals().length, 0);
  });

  it('resolves false on explicit deny', async () => {
    const seen: string[] = [];
    bind((req) => seen.push(req.reqId));
    const promise = requestApproval({
      tool: 'whale_zip_files',
      summary: 'Zip 3 items',
      details: [],
    });
    await tick();
    resolveApproval(seen[0], false);
    assert.equal(await promise, false);
  });

  it('auto-denies when the user does not answer in time', async () => {
    const settled: McpApprovalSettlement[] = [];
    bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => true,
      notifySettled: (settlement) => settled.push(settlement),
    });
    const promise = requestApproval({
      tool: 'whale_move_files',
      summary: 'Move 1 item',
      details: ['a.txt'],
      timeoutMs: 20,
    });
    const reqId = pendingApprovals()[0].reqId;
    assert.equal(await promise, false);
    assert.equal(pendingApprovals().length, 0);
    assert.deepEqual(settled, [{ reqId, reason: 'timeout' }]);
  });

  it('shows one request at a time, then promotes the next when the head settles', async () => {
    const seen: McpApprovalRequest[] = [];
    bind((req) => seen.push(req));
    const p1 = requestApproval({ tool: 't1', summary: 'first', details: [] });
    const p2 = requestApproval({ tool: 't2', summary: 'second', details: [] });
    await tick();
    // Only the head is broadcast; the second is queued, not shown.
    assert.equal(seen.length, 1);
    assert.equal(pendingApprovals().length, 1);
    assert.equal(pendingApprovals()[0].tool, 't1');

    resolveApproval(seen[0].reqId, true);
    assert.equal(await p1, true);
    await tick();
    assert.equal(seen.length, 2);
    assert.equal(seen[1].tool, 't2');
    // The promoted request got its expiry stamped only now.
    assert.ok(seen[1].expiresAt >= seen[0].expiresAt);
    assert.equal(pendingApprovals()[0].reqId, seen[1].reqId);

    resolveApproval(seen[1].reqId, true);
    assert.equal(await p2, true);
  });

  it('does not run a queued request’s timeout clock while another dialog is up', async () => {
    const seen: McpApprovalRequest[] = [];
    bind((req) => seen.push(req));
    const p1 = requestApproval({ tool: 't1', summary: 'first', details: [], timeoutMs: 5_000 });
    const p2 = requestApproval({ tool: 't2', summary: 'second', details: [], timeoutMs: 30 });
    await tick();
    const head = seen[0];
    assert.equal(pendingApprovals()[0].reqId, head.reqId);
    // Well past the queued request's 30 ms budget: it must still be waiting.
    await sleep(60);
    assert.equal(pendingApprovals()[0].reqId, head.reqId);
    assert.equal(seen.length, 1);

    // Answering the head promotes the queued request and starts its clock.
    resolveApproval(head.reqId, false);
    assert.equal(await p1, false);
    await tick();
    assert.equal(seen.length, 2);
    assert.equal(await p2, false);
    assert.equal(pendingApprovals().length, 0);
  });

  it('fails closed immediately when the queue is full', async () => {
    bind(() => undefined);
    const accepted: Promise<boolean>[] = [];
    for (let i = 0; i < MAX_PENDING_APPROVALS; i += 1) {
      accepted.push(requestApproval({ tool: `t${i}`, summary: 's', details: [] }));
    }
    await tick();
    assert.equal(pendingApprovals().length, 1);
    const overflow = await requestApproval({ tool: 'overflow', summary: 's', details: [] });
    assert.equal(overflow, false);
    denyAllPending();
    assert.deepEqual(await Promise.all(accepted), accepted.map(() => false));
  });

  it('denyAllPending rejects every outstanding request (window closed)', async () => {
    const seen: string[] = [];
    bind((req) => seen.push(req.reqId));
    const p1 = requestApproval({ tool: 't1', summary: 's', details: [] });
    const p2 = requestApproval({ tool: 't2', summary: 's', details: [] });
    await tick();
    // Only the head is visible; the queued one is still outstanding.
    assert.equal(seen.length, 1);
    assert.equal(pendingApprovals().length, 1);
    denyAllPending();
    assert.equal(await p1, false);
    assert.equal(await p2, false);
    // Quitting does not promote the queued request into a fresh dialog.
    assert.equal(seen.length, 1);
    assert.equal(pendingApprovals().length, 0);
  });

  it('closes both approval surfaces when either one answers', async () => {
    const dismissed: string[] = [];
    const settled: McpApprovalSettlement[] = [];
    const closeDesktop: Array<(reqId: string) => void> = [];
    bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => true,
      present: (_req, onClosed) => {
        closeDesktop.push(onClosed);
      },
      dismiss: (reqId) => dismissed.push(reqId),
      notifySettled: (settlement) => settled.push(settlement),
    });
    const promise = requestApproval({
      tool: 'whale_move_files',
      summary: 'Move one item',
      details: [],
    });
    const reqId = pendingApprovals()[0].reqId;

    resolveApproval(reqId, true);
    assert.equal(await promise, true);
    assert.deepEqual(dismissed, [reqId]);
    assert.deepEqual(settled, [{ reqId, reason: 'answer' }]);

    // A late native-window close must not reverse the explicit allow or
    // interfere with a subsequent request.
    closeDesktop[0](reqId);
    assert.equal(pendingApprovals().length, 0);
  });

  it('treats closing the desktop window as denial and dismisses on timeout', async () => {
    const closers = new Map<string, (reqId: string) => void>();
    const dismissed: string[] = [];
    bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => true,
      present: (req, onClosed) => closers.set(req.reqId, onClosed),
      dismiss: (reqId) => dismissed.push(reqId),
    });

    const closedRequest = requestApproval({
      tool: 't1',
      summary: 'close',
      details: [],
    });
    const firstId = pendingApprovals()[0].reqId;
    closers.get(firstId)?.(firstId);
    assert.equal(await closedRequest, false);
    assert.equal(resolveApproval(firstId, true), false);
    assert.deepEqual(dismissed, [firstId]);

    const timedRequest = requestApproval({
      tool: 't2',
      summary: 'timeout',
      details: [],
      timeoutMs: 20,
    });
    const secondId = pendingApprovals()[0].reqId;
    assert.equal(await timedRequest, false);
    assert.deepEqual(dismissed, [firstId, secondId]);
  });

  it('fails closed when desktop window creation throws', async () => {
    let broadcasts = 0;
    bindApprovalTransport({
      broadcast: () => {
        broadcasts += 1;
      },
      hasWindows: () => true,
      present: () => {
        throw new Error('window creation failed');
      },
    });
    const allowed = await requestApproval({
      tool: 't1',
      summary: 'cannot present',
      details: [],
    });
    assert.equal(allowed, false);
    assert.equal(broadcasts, 0);
    assert.equal(pendingApprovals().length, 0);
  });

  it('ignores a stale resolve for an unknown reqId', async () => {
    const seen: string[] = [];
    bind((req) => seen.push(req.reqId));
    const promise = requestApproval({
      tool: 'whale_create_folder',
      summary: 'Create folder x',
      details: [],
    });
    await tick();
    // A late/duplicate answer for an already-settled id must not throw…
    resolveApproval('nonexistent', true);
    // …and the real answer still settles the real request.
    resolveApproval(seen[0], true);
    assert.equal(await promise, true);
  });
});
