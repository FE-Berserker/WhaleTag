import type { MessageBoxOptions } from 'electron';
import { drainMetadataRetries, setMetadataClosing } from './metadata-retry';

const messages = {
  en: [
    'The retry queue has unsaved changes.',
    'If you quit now, pending tasks or their progress may be lost after restart. Check disk space and permissions for the app data folder. Staying open lets WhaleTag keep trying to save the queue.',
    'Stay open', 'Retry saving and quit', 'Quit without saving',
  ],
  zh: [
    '待处理任务队列尚未保存',
    '现在退出，重启后可能丢失待处理任务或处理进度。请检查磁盘空间和应用数据目录的写入权限。留在应用中，WhaleTag 会继续尝试保存队列。',
    '留在应用中', '重试保存并退出', '不保存并退出',
  ],
  'zh-TW': [
    '待處理工作佇列尚未儲存',
    '現在結束，重新啟動後可能遺失待處理工作或處理進度。請檢查磁碟空間與應用程式資料夾的寫入權限。保持開啟時，WhaleTag 會繼續嘗試儲存佇列。',
    '保持開啟', '重試儲存並結束', '不儲存並結束',
  ],
  ja: [
    '再試行キューが保存されていません',
    'このまま終了すると、再起動時に保留中のタスクや進行状況が失われる可能性があります。ディスクの空き容量とアプリのデータフォルダーへの書き込み権限を確認してください。開いたままにすると、保存を再試行します。',
    '開いたままにする', '保存を再試行して終了', '保存せずに終了',
  ],
  ko: [
    '재시도 대기열이 저장되지 않았습니다',
    '지금 종료하면 다시 시작할 때 대기 중인 작업이나 진행 상황이 사라질 수 있습니다. 디스크 여유 공간과 앱 데이터 폴더의 쓰기 권한을 확인하세요. 앱을 열어 두면 저장을 계속 시도합니다.',
    '열어 두기', '저장 재시도 후 종료', '저장하지 않고 종료',
  ],
};

export function metadataExitPrompt(locale: string): MessageBoxOptions {
  const language = locale.toLowerCase();
  const key = language.startsWith('zh') ? (/tw|hk|hant/.test(language) ? 'zh-TW' : 'zh')
    : language.startsWith('ja') ? 'ja' : language.startsWith('ko') ? 'ko' : 'en';
  const [message, detail, ...buttons] = messages[key];
  return { title: 'WhaleTag', type: 'warning', message, detail, buttons, defaultId: 0, cancelId: 0, noLink: true };
}

/** The renderer might be hung or already gone. Only a native, explicit
 * choice may abandon unsaved tasks. No services have been stopped yet. */
export async function confirmMetadataExit(ask: () => Promise<number>): Promise<boolean> {
  setMetadataClosing(true);
  let proceed = false;
  try {
    while (!(await drainMetadataRetries())) {
      const response = await ask();
      if (response === 2) break;
      if (response !== 1) return false;
    }
    proceed = true;
    return true;
  } finally {
    if (!proceed) setMetadataClosing(false);
  }
}
