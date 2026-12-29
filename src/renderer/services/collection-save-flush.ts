import { notifyApp } from './app-notice';
import { errorMessage } from './errors';

const pending = new Set<Promise<void>>();
let flushProfile: (() => Promise<unknown>) | undefined;

export function setCollectionProfileFlush(flush: () => Promise<unknown>): void {
  flushProfile = flush;
}

/** A receipt must bypass the ordinary one-second settings throttle. */
export async function flushCollectionProfile(): Promise<void> {
  if (!flushProfile) throw new Error('Collection persistence is not available');
  await flushProfile();
}

export function trackCollectionSave(save: Promise<void>): void {
  const task = save.catch((error: unknown) => notifyApp(errorMessage(error)));
  pending.add(task);
  void task.finally(() => pending.delete(task));
}

/** First drain the conservative in-flight record. If a receipt arrives
 * during shutdown, drain its Redux update before acknowledging the close. */
export async function flushCollectionSaves(flush: () => Promise<unknown>): Promise<void> {
  const active = [...pending];
  await flush();
  if (!active.length) return;
  await Promise.allSettled(active);
  await flush();
}
