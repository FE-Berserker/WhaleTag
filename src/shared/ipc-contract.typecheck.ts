/**
 * Compile-time pin for the typed IPC bridge (one channel of each shape:
 * a path, no argument, an optional second argument).
 *
 * This file is never executed. `npm run type-check` is its test: every
 * `@ts-expect-error` below must still be an error and everything else must
 * still compile. When a channel's arguments change, the lines that spell
 * them wrong on purpose stop being wrong and the check fails until this
 * file follows — which is exactly when `preload.ts` and the matching
 * `typedHandle` need a look too.
 */
import type { DirEntry, IpcChannels, IpcInvoke } from './ipc-types';

declare const listDirectory: IpcInvoke<'fs:listDirectory'>;
declare const readTextFile: IpcInvoke<'fs:readTextFile'>;
declare const getVersion: IpcInvoke<'app:getVersion'>;
declare const setAllowedRoots: IpcInvoke<'fs:setAllowedRoots'>;

/** Called by nothing; its body only has to compile. */
export function ipcContractTypeChecks(): void {
  const entries: Promise<DirEntry[]> = listDirectory('C:/root');
  const text: Promise<string> = readTextFile('C:/root/a.txt');
  const version: Promise<string> = getVersion();
  const roots: Promise<void> = setAllowedRoots(['C:/root'], ['D:/media']);
  const rootsToo: Promise<void> = setAllowedRoots(['C:/root']);
  const result: IpcChannels['fs:listDirectory']['result'] = [];
  const args: IpcChannels['fs:readTextFile']['args'] = ['C:/root/a.txt'];
  // @ts-expect-error — the directory path is a string
  void listDirectory(42);
  // @ts-expect-error — the path argument is required
  void listDirectory();
  // @ts-expect-error — a listing resolves to entries, not to text
  const wrong: Promise<string> = listDirectory('C:/root');
  // @ts-expect-error — app:getVersion takes no argument
  void getVersion('x');
  // @ts-expect-error — the result is the channel's, not the caller's choice
  const wrongResult: IpcChannels['app:getVersion']['result'] = 42;
  // @ts-expect-error — the roots are strings
  void setAllowedRoots(42);
  // @ts-expect-error — the read-only roots are an array of strings, or absent
  void setAllowedRoots(['C:/root'], 'D:/media');
  // @ts-expect-error — registering roots resolves to nothing
  const rooted: Promise<string> = setAllowedRoots(['C:/root']);
  void [entries, text, version, roots, rootsToo, result, args, wrong, wrongResult, rooted];
}
