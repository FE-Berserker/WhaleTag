import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { IpcChannels } from '../../shared/ipc-types';

/**
 * `ipcMain.handle` for a channel listed in `IpcChannels`
 * (shared/ipc-types.ts): the handler's arguments and return value are checked
 * against the same definition preload and the renderer compile against.
 *
 * At runtime this is `ipcMain.handle` and nothing more. Arguments still
 * arrive untyped (the wire is structured clone, not TypeScript), so a
 * handler keeps validating whatever it passes on — a path that is not a
 * string fails the allowed-roots gate rather than reaching the filesystem.
 */
export function typedHandle<C extends keyof IpcChannels>(
  channel: C,
  handler: (
    event: IpcMainInvokeEvent,
    ...args: IpcChannels[C]['args']
  ) => IpcChannels[C]['result'] | Promise<IpcChannels[C]['result']>
): void {
  ipcMain.handle(channel, handler);
}
