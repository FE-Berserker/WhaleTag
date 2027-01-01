import type { TFunction } from 'i18next';
import type { FileTransferResult } from '../../shared/ipc-types';
import { notifyApp } from './app-notice';

/** The disk operation succeeded. Keep navigation, refresh and tab updates
 * on the success path even when there is a separate metadata warning. */
export function notifyTransferResult(result: FileTransferResult, name: string, t: TFunction): void {
  if (result?.metadataSynced === false) {
    notifyApp(t('transferMetadataFailed', { name }), 'warning');
  }
}
