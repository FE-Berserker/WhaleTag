import { randomUUID } from 'node:crypto';
import { lstatSync, promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import type { MetadataRetry, MetadataRetryList, TagEdit } from '../../shared/ipc-types';
import { assertLexicallyWithinAllowedRoot, assertNotLocationRoot, assertWithinAllowedRoot, assertWritable } from '../allowed-roots';
import { hasMetaDirSegment } from '../meta-dir';
import { copySidecar, moveSidecar, RetryNeedsReview, retryTagStamp, type RetryGuard } from '../sidecar';
import { identityFromStat } from '../sidecar-identity';
import { withLock } from '../dir-lock';
import { isSameOrDescendantPath } from '../path-fold';
import { checkMoveRoots, cleanVerifiedMove, copyAcrossVolumes, inspectMovePlan, planMove } from './cross-volume-move';
import { MetadataRetryStore, type RetryTask as Task, type Transfer } from './metadata-retry-store';

// Only main can register tasks. Destructive cleanup requires a separate
// confirmation, and the renderer cannot supply paths, identities or snapshots.
const tasks = new Map<string, Task>();
const discarding = new Set<string>();
let notify: (() => void) | undefined;
let scheduled = false;
let store: MetadataRetryStore | undefined;
let storageError: MetadataRetryList['storageError'];
let dirty = false;
let pendingProfile: string | undefined;
let saveTimer: NodeJS.Timeout | undefined;
let delayMs = 1_000;
let closing = false;
let writes = Promise.resolve();
const active = new Set<Promise<unknown>>();

function cancelScheduledSave(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
}

// Retry only the queue snapshot. Neither a timer nor restored permissions
// authorize replaying a file operation or writing a user's sidecar.
function scheduleSave(): void {
  if (closing || saveTimer || (!pendingProfile && !store)) return;
  if (storageError === 'read' && !pendingProfile) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    void flushMetadataRetries().catch((error) => {
      console.error('[metadata] background save failed', error);
      scheduleSave();
    });
  }, delayMs);
  saveTimer.unref();
  delayMs = Math.min(delayMs * 2, 30_000);
}

/** Draining only the write queue would miss a retry still inside a directory lock. */
export async function trackMetadataWork<T>(start: () => Promise<T>): Promise<T> {
  if (closing) throw new Error('Cannot start a file operation during shutdown');
  const operation = start();
  active.add(operation);
  try {
    return await operation;
  } finally {
    active.delete(operation);
  }
}

export async function drainMetadataRetries(): Promise<boolean> {
  do {
    while (active.size) await Promise.allSettled([...active]);
    await flushMetadataRetries();
  } while (active.size || (dirty && !storageError));
  // An unreadable existing queue by itself has no in-memory changes to lose.
  return !dirty;
}

/** Stop admitting new producers while confirming exit. Cancel keeps the
 * same in-memory tasks and restarts the background save schedule. */
export function setMetadataClosing(value: boolean): void {
  closing = value;
  if (value) cancelScheduledSave();
  else if (storageError) scheduleSave();
}

async function loadProfile(profile: string): Promise<boolean> {
  try {
    if (!store) {
      await fs.mkdir(profile, { recursive: true, mode: 0o700 });
      store = new MetadataRetryStore(profile);
    }
    const loaded = await store.load();
    // A failed initial read may have left tasks in memory. Do not publish
    // anything until we can read and validate the entire original document.
    if (loaded.some(({ id }) => tasks.has(id))) throw new Error('Conflicting metadata task ID');
    for (const task of loaded) tasks.set(task.id, task);
    pendingProfile = undefined;
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Only filesystem failures are retried. An unsafe path or invalid
    // document must never become an empty replacement queue.
    pendingProfile = code ? profile : undefined;
    if (storageError !== 'read' || !pendingProfile) {
      console.error('[metadata] retry queue could not be loaded, preserving file', error);
      changed();
    }
    storageError = 'read';
    scheduleSave();
    return false;
  }
}

/** Runs before IPC registration. No task path is accessed at startup. */
export async function initMetadataRetries(profile: string): Promise<void> {
  cancelScheduledSave();
  await writes;
  cancelScheduledSave();
  delayMs = 1_000;
  closing = false;
  tasks.clear();
  store = undefined;
  pendingProfile = undefined;
  dirty = false;
  storageError = undefined;
  await loadProfile(profile);
}

function modified(): void {
  dirty = true;
  changed();
}

// Serialize snapshots, including the dirty-bit test. An enqueue during an
// atomic write must force a later snapshot before its caller returns.
// Persistence errors must never reject a successful user-file operation.
function saveQueue(remove?: Task): Promise<boolean> {
  const result = writes.then(async () => {
    if (storageError === 'read') {
      if (!pendingProfile || !(await loadProfile(pendingProfile))) return false;
    }
    if (!dirty && !remove) {
      if (storageError) changed();
      storageError = undefined;
      cancelScheduledSave();
      delayMs = 1_000;
      return true;
    }
    dirty = false;
    try {
      // Keep the task claimed and visible until the replacement succeeds.
      // A later queued snapshot must see its removal only on success.
      if (store) await store.save(remove
        ? [...tasks.values()].filter((task) => task !== remove)
        : tasks.values());
      cancelScheduledSave();
      delayMs = 1_000;
      if (remove) tasks.delete(remove.id);
      if (remove || storageError) changed();
      if (dirty) {
        // An enqueue during this snapshot still needs a follow-up. A
        // successful startup read must not be retried after the merge.
        if (storageError === 'read') storageError = 'write';
        scheduleSave();
      } else storageError = undefined;
      return true;
    } catch (error) {
      dirty = true;
      if (storageError !== 'write') {
        storageError = 'write';
        console.error('[metadata] failed to persist pending metadata', error);
        changed();
      }
      scheduleSave();
      return false;
    }
  });
  writes = result.then(() => undefined);
  return result;
}

export async function flushMetadataRetries(): Promise<void> {
  await saveQueue();
}

export function metadataRetryList(): MetadataRetryList {
  const display = (file: string) => {
    try {
      assertLexicallyWithinAllowedRoot(file);
      return file;
    } catch {
      return path.basename(file);
    }
  };
  const items = listMetadataRetries().map((item) => ({
    ...item, target: display(item.target),
    ...(item.cleanupSource ? { cleanupSource: display(item.cleanupSource) } : {}),
  }));
  return { items, storageError };
}

// Listing interrupted copies is read-only. Do not touch a recorded path
// during bootstrap, before the user has authorized both current locations.
const inspecting = new WeakMap<Task, ReturnType<typeof inspectMovePlan>>();

export async function readMetadataRetryList(): Promise<MetadataRetryList> {
  const result = metadataRetryList();
  for (const item of result.items) {
    const task = tasks.get(item.id);
    if (!task?.copyPlan || !task.transfer?.sourceId || task.status === 'running') continue;
    let inspection = inspecting.get(task);
    if (!inspection) {
      const { source, sourceId } = task.transfer;
      inspection = inspectMovePlan(source, task.target, sourceId, task.copyPlan, task.ownership, task.targetId)
        .finally(() => { inspecting.delete(task); });
      inspecting.set(task, inspection);
    }
    const inspected = await inspection;
    item.copyCheck = typeof inspected === 'string' ? inspected : 'owned';
  }
  // A long verification might outlive permission changes or a dismissal.
  const checks = new Map(result.items.map(({ id, copyCheck }) => [id, copyCheck]));
  const current = metadataRetryList();
  for (const item of current.items) {
    if (item.copyCheck) item.copyCheck = checks.get(item.id) ?? 'checking';
  }
  return current;
}

export function setRetryBroadcast(listener: () => void): void {
  notify = listener;
}

function changed(): void {
  if (!notify || scheduled) return;
  scheduled = true;
  setImmediate(() => {
    scheduled = false;
    notify?.();
  });
}

export function listMetadataRetries(): MetadataRetry[] {
  return Array.from(tasks.values(), ({ id, target, status, cleanup, copyPlan, transfer }) => ({
    id, target, status, ...((copyPlan || cleanup) && transfer ? { cleanupSource: transfer.source } : {}),
    ...(copyPlan ? { copyCheck: 'checking' as const } : {}),
  }));
}

export function discardMetadataRetry(id: string): Promise<void> {
  return trackMetadataWork(() => discard(id));
}

async function discard(id: string): Promise<void> {
  const task = tasks.get(id);
  if (!task || task.status === 'running' || discarding.has(id)) return;
  // Other concurrent saves must not serialize a review item as "running".
  discarding.add(id);
  try {
    await saveQueue(task);
  } finally {
    discarding.delete(id);
  }
}

// Failure to establish identity must never turn a successful file operation
// into an exception. Fail closed if a retry is actually needed.
export async function captureIdentity(file: string): Promise<string | undefined> {
  try {
    return identityFromStat(await fs.lstat(file, { bigint: true }));
  } catch (error) {
    console.warn('[metadata] unable to establish file identity', error);
    return undefined;
  }
}

function enqueue(target: string, targetId: string | undefined, steps: Pick<Task, 'transfer' | 'stamp'>) {
  const id = randomUUID();
  tasks.set(id, { id, target, targetId, status: targetId ? 'pending' : 'changed', ...steps });
  modified();
}

export function queueTransfer(target: string, targetId: string | undefined, transfer: Transfer): void {
  enqueue(target, targetId, { transfer });
}

export function queueTagStamp(edit: TagEdit, workflow: string[], targetId?: string, previousTags?: string[]): void {
  const stamp = { edit, workflow, previousTags };
  // The same drop may have failed both to inherit the source metadata
  // and to add the board's tag. Keep their original order on retry.
  for (const task of tasks.values()) {
    if (targetId && task.targetId === targetId && task.target === edit.filePath &&
        task.transfer?.kind === 'import' && !task.stamp && !task.attempt && !task.transfer.progress.published &&
        !discarding.has(task.id) && task.status !== 'running' && task.status !== 'review') {
      task.stamp = stamp;
      modified();
      return;
    }
  }
  enqueue(edit.filePath, targetId, { stamp });
}

class EntryChanged extends Error {}
class SourceAccessRequired extends Error {}

function assertDestination(file: string): void {
  if (hasMetaDirSegment(file)) throw new EntryChanged();
  assertWithinAllowedRoot(file);
  assertNotLocationRoot(file);
  const parent = path.dirname(file);
  assertWithinAllowedRoot(parent);
  if (hasMetaDirSegment(realpathSync(parent))) throw new EntryChanged();
  assertWritable(parent);
  assertWritable(file);
}

function checkIdentity(file: string, expected?: string): void {
  const current = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!expected || !current || identityFromStat(current) !== expected) throw new EntryChanged();
}

// Recheck inside the directory lock and at the atomic writer's final
// beforePublish hook, including each Windows rename retry.
function checkTask(task: Task): void {
  assertDestination(task.target);
  checkIdentity(task.target, task.targetId);
  const op = task.transfer;
  if (!op) return;
  if (op.kind === 'move') {
    assertDestination(op.source);
    checkIdentity(path.dirname(op.source), op.sourceId);
    // A newly created namesake (including a dangling link) must never
    // donate or lose its metadata, even if its tags happen to match.
    if (lstatSync(op.source, { throwIfNoEntry: false })) throw new EntryChanged();
    return;
  }
  // Drag/clipboard provenance lives only in the originating process. A
  // stored path is never an authorization to reach outside current roots.
  if (op.kind === 'copy' || (task.restored && !op.progress.meta)) {
    try {
      assertWithinAllowedRoot(op.source);
      assertNotLocationRoot(op.source);
      assertWithinAllowedRoot(path.dirname(op.source));
      if (hasMetaDirSegment(realpathSync(path.dirname(op.source)))) throw new EntryChanged();
    } catch (error) {
      if (op.kind === 'import') throw new SourceAccessRequired();
      throw error;
    }
  }
  if (!op.progress.meta) checkIdentity(op.source, op.sourceId);
}

// A source cleanup has its own explicit, single-item approval path. It is
// never run at startup, by a background save or by the metadata retry API.
export type ConfirmMoveCleanup = (source: string, target: string) => Promise<boolean>;

export function assertNoPendingMove(source: string): void {
  const requested = path.resolve(source);
  for (const task of tasks.values()) {
    if ((!task.copyPlan && !task.cleanup) || !task.transfer) continue;
    const pending = path.resolve(task.transfer.source);
    if (!isSameOrDescendantPath(pending, requested) && !isSameOrDescendantPath(requested, pending)) continue;
    throw new Error(task.copyPlan ? 'Interrupted move. Review both locations before moving again.'
      : 'Move already copied. Review the pending source cleanup before moving again.');
  }
}

async function cleanClaimedMove(task: Task): Promise<void> {
  const { transfer: op, cleanup, target, targetId } = task;
  if (!op?.sourceId || !op.sourceFileId || !cleanup || !targetId) throw new EntryChanged();
  try {
    // Publish destination identities before verification and the first unlink.
    // A later successful autosave still cannot authorize deletion.
    modified();
    if (!(await saveQueue()) || !store) throw new Error('Cannot persist move manifest');
    checkMoveRoots(op.source, target);
    checkIdentity(target, targetId);
    if (lstatSync(op.source, { throwIfNoEntry: false })) checkIdentity(op.source, op.sourceFileId);
    await cleanVerifiedMove(op.source, target, op.sourceId, cleanup);
  } catch (error) {
    task.status = 'failed';
    modified();
    if (!storageError) await saveQueue();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error('Copied to ' + target + ', source cleanup incomplete. Check both locations. ' + detail,
      { cause: error });
  }
}

/** The initial write is a hard barrier. No destination mutation is
 * allowed on a failed or uncertain write, even if autosave later succeeds. */
export async function startCrossVolumeMove(
  source: string, target: string, sourceId: string, sourceFileId: string
): Promise<{ id: string; targetId: string }> {
  if (!store || storageError === 'read') throw new Error('Cannot read the move journal');
  const copyPlan = await planMove(source, target, sourceId);
  checkIdentity(source, sourceFileId);
  const task: Task = {
    id: randomUUID(), status: 'running', target, copyPlan,
    transfer: { kind: 'move', source, sourceId, sourceFileId, progress: {} },
  };
  tasks.set(task.id, task);
  modified();
  try {
    if (!(await saveQueue())) throw new Error('Cannot persist move manifest before copying');
    checkMoveRoots(source, target, sourceId, copyPlan.targetParent);
    checkIdentity(source, sourceFileId);
    const cleanup = await copyAcrossVolumes(source, target, sourceId, copyPlan, async (proof) => {
      const id = await captureIdentity(target);
      if (!id) throw new Error('Cannot verify cross-volume destination identity');
      task.targetId = id;
      task.ownership = proof;
      modified();
      if (!(await saveQueue())) throw new Error('Cannot persist move manifest before writing payload');
    });
    const targetId = task.targetId ?? await captureIdentity(target);
    if (!targetId) throw new Error('Cannot verify cross-volume destination identity');
    task.targetId = targetId;
    task.cleanup = cleanup;
    delete task.ownership;
    delete task.copyPlan;
  } catch (error) {
    task.status = 'failed';
    modified();
    if (!storageError) await saveQueue();
    throw error;
  }
  await cleanClaimedMove(task);
  return { id: task.id, targetId: task.targetId };
}

/** Release the directory lock before calling the sidecar code. The same
 * queued ID becomes metadata-only. A crash on either side of the queue
 * replacement leaves a recoverable stage, never a second copy request. */
export async function finishMoveCleanup(id: string, workflow: string[]): Promise<boolean> {
  const task = tasks.get(id);
  if (!task?.cleanup || task.status !== 'running') throw new EntryChanged();
  delete task.cleanup;
  task.status = 'pending';
  return (await runRetries([id], workflow)).length === 1;
}

export function resumeMoveCleanup(id: string, workflow: string[], confirm: ConfirmMoveCleanup) {
  return trackMetadataWork(() => resumeConfirmedMove(id, workflow, confirm));
}

async function resumeConfirmedMove(id: string, workflow: string[], confirm: ConfirmMoveCleanup) {
  const task = tasks.get(id);
  if (!task?.transfer || (!task.cleanup && !task.ownership) || task.status === 'running' || discarding.has(id)) return null;
  const { source, sourceId, sourceFileId } = task.transfer;
  const { target, status } = task;
  task.status = 'running';
  changed();
  try {
    checkMoveRoots(source, target);
    // Never use a renderer indication or a previous list inspection as proof.
    const candidate = task.copyPlan && task.ownership && sourceId
      ? await inspectMovePlan(source, target, sourceId, task.copyPlan, task.ownership, task.targetId) : undefined;
    if (typeof candidate === 'string' || (!candidate && !task.cleanup)) return null;
    if (!(await confirm(source, target))) return null;
    await withLock(path.dirname(target), async () => {
      if (candidate) {
        checkMoveRoots(source, target, sourceId, candidate.targetParent);
        checkIdentity(source, sourceFileId);
        checkIdentity(target, task.targetId);
        task.cleanup = candidate;
        delete task.copyPlan;
        delete task.ownership;
      }
      // Persists the normal cleanup manifest before the first unlink and
      // rechecks all identities and hashes after the confirmation dialog.
      await cleanClaimedMove(task);
    });
    const metadataSynced = await finishMoveCleanup(id, workflow);
    return { source, target, metadataSynced };
  } finally {
    if ((task.cleanup || task.copyPlan) && task.status === 'running') {
      task.status = status;
      changed();
    }
  }
}

async function resume(task: Task, workflow: string[]): Promise<void> {
  const check = () => checkTask(task);
  check();
  if (!task.targetId) throw new EntryChanged();
  const op = task.transfer;
  const guard: RetryGuard = {
    id: task.id, identity: task.targetId, attempt: task.attempt,
    check, workflow, stamp: task.stamp,
    checkSource: (recordedId) => {
      if (recordedId && recordedId !== op?.sourceFileId) throw new EntryChanged();
    },
    prepare: async (attempt) => {
      const previous = task.attempt;
      task.attempt = attempt;
      dirty = true;
      if (!(await saveQueue())) {
        task.attempt = previous;
        dirty = true;
        throw new Error('Could not save pending metadata write');
      }
    },
    abort: () => {
      if (task.attempt) delete task.attempt.staged;
      dirty = true;
    },
    checkpoint: async () => {
      dirty = true;
      if (!(await saveQueue())) throw new Error('Could not save transfer progress');
    },
  };
  if (op) {
    const sync = op.kind === 'move' ? moveSidecar : copySidecar;
    await sync(op.source, task.target, op.progress, guard);
  } else if (task.stamp) {
    await retryTagStamp(task.target, guard);
  }
}

/** Claim synchronously before awaiting any IO. Double clicks, stale IDs and
 * concurrent requests cannot repeat a completed write. Index work is separate. */
export function retryMetadata(ids: string[], workflow: string[]): Promise<string[]> {
  return trackMetadataWork(() => runRetries(ids, workflow));
}

async function runRetries(ids: string[], workflow: string[]): Promise<string[]> {
  const batch: Task[] = [];
  for (const id of ids) {
    const task = tasks.get(id);
    if (!task || task.copyPlan || task.cleanup || discarding.has(id) || task.status === 'running' || task.status === 'review') continue;
    task.status = 'running';
    batch.push(task);
  }
  if (!batch.length) return [];
  modified();
  const synced: string[] = [];
  let saved = await saveQueue();
  for (const task of batch) {
    if (!saved) {
      // A queue failure also prevents us from safely starting the next item.
      task.status = 'failed';
      modified();
      continue;
    }
    try {
      await resume(task, workflow);
      saved = await saveQueue(task);
      if (saved) synced.push(task.target);
      else {
        task.status = 'failed';
        modified();
      }
    } catch (error) {
      task.status = error instanceof RetryNeedsReview ? 'review'
        : error instanceof EntryChanged ? 'changed'
        : error instanceof SourceAccessRequired ? 'sourceAccess' : 'failed';
      console.warn('[metadata] retry failed', task.target, error);
      modified();
      saved = !storageError && await saveQueue();
    }
  }
  return synced;
}
