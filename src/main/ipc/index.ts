import { registerFsReadHandlers } from './fs-read';
import { registerFsWriteHandlers } from './fs-write';
import { registerFileClipboardHandlers } from './file-clipboard';
import { registerFsRootsHandlers } from './fs-roots';
import { registerDialogHandlers } from './dialogs';
import { registerShellHandlers } from './shell';
import { registerSearchIndexHandlers } from './search-index';
import { registerMetaHandlers } from './meta';
import { registerThumbnailHandlers } from './thumbnails';
import { registerExtensionHandlers } from './extensions';
import { registerWindowHandlers } from './window';
import { registerPersistHandlers } from './persist';
import { registerMcpHandlers } from '../mcp/ipc-mcp';
import { registerWinShareHandlers } from './win-share';
import { registerAppHandlers, type AppHandlerDeps } from './app';
import { registerOnboardingHandlers } from './onboarding';

/**
 * IPC registrar — thin composition root after the 2026-07-18 god-file split
 * (docs/01 §13). The old 1.4k-line `ipc.ts` mixed 87 inline handlers with
 * ~600 lines of business logic; each domain now owns a module in this
 * directory and this file only wires them up. Behavior is unchanged.
 *
 * Every `ipcMain.handle` / `ipcMain.on` of the desktop transport is
 * registered here — including the `app:*` family, which used to live in
 * main.ts next to the window lifecycle. `appDeps` carries the three things
 * those handlers need from that lifecycle (docs/01 §13).
 *
 * Called once from main.ts after the app is ready.
 */
export function registerIpcHandlers(appDeps: AppHandlerDeps): void {
  registerAppHandlers(appDeps);
  registerFsReadHandlers();
  registerFsWriteHandlers();
  registerFileClipboardHandlers();
  registerFsRootsHandlers();
  registerDialogHandlers();
  registerShellHandlers();
  registerSearchIndexHandlers();
  registerMetaHandlers();
  registerThumbnailHandlers();
  registerExtensionHandlers();
  registerWindowHandlers();
  registerPersistHandlers();
  registerMcpHandlers();
  registerWinShareHandlers();
  registerOnboardingHandlers();
}
