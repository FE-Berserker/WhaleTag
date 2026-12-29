import { realpathSync } from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';
import type { DirectorySnapshotOptions } from '../shared/ipc-types';
import { assertWithinAllowedRoot } from './allowed-roots';
import { onSelectionInvalidated } from './services/directory-selection';
import {
  readDirectorySnapshot, type DirectoryReply, type DirectoryRequest,
} from './services/directory-snapshot';

interface Pending {
  dir: string;
  resolve: (json: string) => void;
  reject: (error: Error) => void;
  progress?: (json: string) => void;
}

// A failed worker may have sent part of a stream. Recheck permission and
// replace it with one authoritative array, never a second partial stream.
class WorkerUnavailable extends Error {}

export class DirectoryWorker {
  private thread?: Worker;
  private idle?: NodeJS.Timeout;
  private disabled = false;
  private next = 0;
  private pending = new Map<number, Pending>();

  constructor(private readonly create: () => Worker) {}

  private armIdle() {
    if (this.pending.size || !this.thread) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), 60000);
    this.idle.unref();
  }

  start() {
    if (this.thread || this.disabled) return;
    try {
      const thread = this.create();
      this.thread = thread;
      thread.on('message', (reply: DirectoryReply) => {
        if (this.thread !== thread) return;
        const job = this.pending.get(reply.id);
        if (!job) return;
        try {
          if ('error' in reply) throw new Error(reply.error);
          // A location may have been removed during a long scan.
          assertWithinAllowedRoot(job.dir);
          if ('progress' in reply) {
            job.progress?.(reply.progress);
            return;
          }
          job.resolve(reply.result);
        } catch (error) {
          job.reject(error as Error);
        }
        this.pending.delete(reply.id);
        this.armIdle();
      });
      thread.on('error', (e) => {
        if (this.thread === thread) this.fail(e);
      });
      thread.on('exit', (code) => {
        if (this.thread === thread) this.fail(new Error('Directory worker exited ' + code));
      });
      thread.unref();
      this.armIdle();
    } catch (error) {
      this.fail(error);
    }
  }

  invalidate(parent: string) {
    this.thread?.postMessage({ invalidate: parent });
  }

  private fail(error: unknown) {
    this.disabled = true;
    console.warn('Directory worker unavailable, using portable snapshots:', error);
    this.close(new WorkerUnavailable());
  }

  close(reason: Error = new Error('Directory worker closed')) {
    clearTimeout(this.idle);
    const thread = this.thread;
    this.thread = undefined;
    if (thread) void thread.terminate().catch((e) => console.warn('Directory worker shutdown:', e));
    for (const job of this.pending.values()) job.reject(reason);
    this.pending.clear();
  }

  async snapshot(dir: string, options: DirectorySnapshotOptions, progress?: (json: string) => void) {
    assertWithinAllowedRoot(dir);
    this.start();
    const thread = this.thread;
    if (!thread) return readDirectorySnapshot(dir, options, progress);
    const request: DirectoryRequest = {
      id: ++this.next, dir, real: realpathSync(dir), options, preview: !!progress,
    };
    clearTimeout(this.idle);
    try {
      return await new Promise<string>((resolve, reject) => {
        this.pending.set(request.id, { dir, resolve, reject, progress });
        try {
          thread.postMessage(request);
        } catch (error) {
          this.pending.delete(request.id);
          this.armIdle();
          reject(error as Error);
        }
      });
    } catch (error) {
      if (!(error instanceof WorkerUnavailable)) throw error;
      assertWithinAllowedRoot(dir);
      return readDirectorySnapshot(dir, options);
    }
  }
}

// The TypeScript test runner and other non-desktop consumers have no bundle.
const desktop = process.type === 'browser'
  ? new DirectoryWorker(() => new Worker(path.join(__dirname, 'directory-worker.js')))
  : undefined;

export function startDirectoryWorker(): void {
  if (!desktop) return;
  onSelectionInvalidated((parent) => desktop.invalidate(parent));
  desktop.start();
}

export function stopDirectoryWorker(): void {
  onSelectionInvalidated();
  desktop?.close();
}

export function desktopSnapshot(
  dir: string, options: DirectorySnapshotOptions, progress?: (json: string) => void
): Promise<string> {
  if (desktop) return desktop.snapshot(dir, options, progress);
  return readDirectorySnapshot(dir, options, progress);
}
