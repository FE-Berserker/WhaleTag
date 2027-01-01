import { promises as fs, lstatSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import type { MetadataRetry, TagEdit } from '../../shared/ipc-types';
import { atomicWriteText, syncParentDirectory } from '../atomic-write';
import { isDeviceNamespacePath } from '../allowed-roots';
import { hasMetaDirSegment } from '../meta-dir';
import { isSafeSidecarName } from '../sidecar-identity';
import type { RetryAttempt, TransferProgress } from '../sidecar';
import { parseMoveManifest, parseMoveOwnership, type MoveManifest, type MoveOwnership, type MovePlan } from './cross-volume-move';

export interface Transfer {
  kind: 'move' | 'copy' | 'import';
  source: string;
  sourceId?: string;
  sourceFileId?: string;
  progress: TransferProgress;
}

export interface RetryTask extends MetadataRetry {
  targetId?: string;
  transfer?: Transfer;
  stamp?: { edit: TagEdit; workflow: string[]; previousTags?: string[] };
  attempt?: RetryAttempt;
  cleanup?: MoveManifest;
  copyPlan?: MovePlan;
  ownership?: MoveOwnership;
  /** Set by the loader, never trusted from the document. */
  restored?: boolean;
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid metadata retry document');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function validPath(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0') && path.isAbsolute(value) &&
    path.normalize(value) === value && !isDeviceNamespacePath(value) &&
    !hasMetaDirSegment(value) && isSafeSidecarName(path.basename(value));
}

function optionalIdentity(value: unknown): asserts value is string | undefined {
  requireValid(value === undefined || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)));
}

// Parse without touching any paths in the document. Interrupted copies are
// inspected separately, after the current location gates are set.
function parseTask(input: unknown, version: number): RetryTask {
  const legacy = version === 1;
  requireValid(record(input));
  const { id, target, targetId, transfer, stamp, status, attempt } = input;
  requireValid(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id));
  requireValid(validPath(target));
  optionalIdentity(targetId);
  requireValid(status === 'pending' || status === 'failed' || status === 'running' ||
    status === 'changed' || status === 'sourceAccess' || status === 'review');
  const task: RetryTask = {
    id, target, targetId, restored: true,
    status: !targetId ? 'changed' : status === 'running' ? 'pending' : status,
  };
  if (attempt !== undefined) {
    requireValid(!legacy && record(attempt));
    const { before, staged } = attempt;
    requireValid(typeof before === 'string' && /^[a-f0-9]{64}$/.test(before));
    task.attempt = { before };
    if (staged !== undefined) {
      requireValid(record(staged));
      const { temp, identity } = staged;
      requireValid(typeof temp === 'string' && /^\.whale-[a-f0-9]{32}\.tmp$/.test(temp));
      requireValid(typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity));
      task.attempt.staged = { temp, identity };
    }
  }
  if (transfer !== undefined) {
    requireValid(record(transfer));
    const { kind, source, sourceId, sourceFileId, progress } = transfer;
    requireValid(kind === 'move' || kind === 'copy' || kind === 'import');
    requireValid(record(progress));
    const { meta, published } = progress;
    requireValid(published === undefined || typeof published === 'boolean');
    requireValid(!published || meta !== undefined);
    if (meta !== undefined) {
      requireValid(record(meta) && (meta.tags === undefined || strings(meta.tags)));
      for (const key of ['color', 'description', 'created', 'modified']) {
        requireValid(meta[key] === undefined || typeof meta[key] === 'string');
      }
      requireValid(!Object.hasOwn(meta, '__proto__'));
    }
    optionalIdentity(sourceId);
    optionalIdentity(sourceFileId);
    // A captured import needs no further access to the external source.
    requireValid((kind === 'import' && meta && source === '') || (validPath(source) && source !== target));
    task.transfer = { kind, source, sourceId, sourceFileId, progress: { meta, published } };
  }
  if (stamp !== undefined) {
    requireValid(!task.transfer || task.transfer.kind === 'import');
    requireValid(record(stamp) && strings(stamp.add) && stamp.add.length && strings(stamp.workflow));
    // There is only one destination. Do not deserialize a second edit path.
    requireValid(stamp.previousTags === undefined || strings(stamp.previousTags));
    task.stamp = {
      edit: { filePath: target, add: stamp.add, remove: [] }, workflow: stamp.workflow,
      previousTags: stamp.previousTags,
    };
  }
  requireValid(task.stamp || task.transfer);
  requireValid(input.ownership === undefined || (version === 5 && input.copyPlan !== undefined && targetId));
  if (input.cleanup !== undefined || input.copyPlan !== undefined) {
    const op = task.transfer;
    requireValid(op?.kind === 'move' && op.sourceId && op.sourceFileId && !task.stamp && !task.attempt &&
      !op.progress.meta && !op.progress.published && (status === 'pending' || status === 'running' || status === 'failed'));
    if (input.copyPlan !== undefined) {
      requireValid(version >= 4 && input.cleanup === undefined && (!!targetId === (input.ownership !== undefined)));
      task.copyPlan = parseMoveManifest(input.copyPlan, true);
      if (input.ownership !== undefined) task.ownership = parseMoveOwnership(input.ownership, task.copyPlan);
      task.status = status === 'running' ? 'pending' : status;
    } else {
      requireValid(version >= 3 && targetId);
      task.cleanup = parseMoveManifest(input.cleanup);
    }
  }
  // Version 1 persisted an entire batch as running without any per-file
  // evidence. Such a task may already have changed the user's metadata.
  if (legacy && status === 'running' && !task.transfer?.progress.published) task.status = 'review';
  return task;
}

function parse(text: string): RetryTask[] {
  const doc: unknown = JSON.parse(text);
  requireValid(record(doc) && (doc.version === 1 || doc.version === 2 || doc.version === 3 || doc.version === 4 || doc.version === 5) && Array.isArray(doc.tasks));
  const version = doc.version;
  const tasks = doc.tasks.map((item) => parseTask(item, version));
  requireValid(new Set(tasks.map(({ id }) => id)).size === tasks.length);
  return tasks;
}

function serialize(tasks: Iterable<RetryTask>): string {
  const rows = Array.from(tasks, ({ id, target, targetId, status, transfer, stamp, attempt, cleanup, copyPlan, ownership }) => ({
    id, target: path.normalize(target), targetId, status, attempt, cleanup, copyPlan, ownership,
    transfer: transfer && (transfer.kind === 'import' && transfer.progress.meta
      ? { ...transfer, source: '', sourceId: undefined }
      : { ...transfer, source: path.normalize(transfer.source) }),
    stamp: stamp && { add: stamp.edit.add, workflow: stamp.workflow, previousTags: stamp.previousTags },
  }));
  // Older readers must refuse a pending deletion, never mistake it for a tag edit.
  const version = rows.some((row) => row.ownership) ? 5
    : rows.some((row) => row.copyPlan) ? 4 : rows.some((row) => row.cleanup) ? 3 : 2;
  const text = JSON.stringify({ version, tasks: rows });
  // A malformed sidecar or unrepresentable path must not poison the next boot.
  parse(text);
  return text;
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

/** Separate from renderer-writable Redux keys. The single-instance main
 * process is the sole writer. Refuse redirected or externally edited files
 * instead of silently replacing an unreadable or newer queue. */
export class MetadataRetryStore {
  private readonly file: string;
  private readonly directory: BigIntStats;
  private previous?: BigIntStats;

  constructor(private readonly profile: string) {
    this.file = path.join(profile, 'metadata-retries.json');
    this.directory = lstatSync(profile, { bigint: true });
    if (!this.directory.isDirectory()) throw new Error('Invalid retry profile directory');
  }

  private inspect() {
    const dir = lstatSync(this.profile, { bigint: true });
    if (!dir.isDirectory() || !sameFile(dir, this.directory)) throw new Error('Retry profile changed');
    const current = lstatSync(this.file, { bigint: true, throwIfNoEntry: false });
    if (current && (!current.isFile() || current.nlink !== 1n)) throw new Error('Unsafe retry file');
    return current;
  }

  private check = () => {
    const current = this.inspect();
    const prev = this.previous;
    if (prev ? !current || !sameFile(prev, current) || current.mtimeNs !== prev.mtimeNs ||
      current.size !== prev.size : current) throw new Error('Metadata retry file changed');
  };

  async load(): Promise<RetryTask[]> {
    // Keep the original identity pinned if a previous open/read failed.
    if (this.previous) this.check();
    else this.previous = this.inspect();
    if (!this.previous) return [];
    const handle = await fs.open(this.file, 'r');
    try {
      if (!sameFile(this.previous, await handle.stat({ bigint: true }))) throw new Error('Retry file replaced');
      const text = await handle.readFile('utf8');
      this.check();
      return parse(text);
    } finally {
      await handle.close();
    }
  }

  async save(tasks: Iterable<RetryTask>): Promise<void> {
    this.check();
    await atomicWriteText(this.file, serialize(tasks), { mode: 0o600, beforePublish: this.check });
    this.previous = this.inspect();
    if (!this.previous) throw new Error('Retry file missing after save');
    await syncParentDirectory(this.file);
  }
}
