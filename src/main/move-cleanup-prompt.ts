import type { MessageBoxOptions } from 'electron';

const messages = {
  en: ['Resume this move?', 'After verification, WhaleTag will permanently remove the remaining originals. No files will be copied again.', 'Source', 'Destination', 'Cancel', 'Verify and clean up'],
  zh: ['继续完成这次跨盘移动？', '核对两端文件后，将永久删除仍留在原处的源文件，不会重新复制。', '来源', '目标', '取消', '核对并清理'],
  'zh-TW': ['繼續完成這次跨磁碟移動？', '核對兩端檔案後，將永久刪除仍留在原處的來源檔案，不會重新複製。', '來源', '目的地', '取消', '核對並清理'],
  ja: ['ドライブ間の移動を再開しますか？', '両方のファイルを確認し、移動元に残っているファイルを完全に削除します。再コピーは行いません。', '移動元', '移動先', 'キャンセル', '確認して削除'],
  ko: ['드라이브 간 이동을 계속할까요?', '양쪽 파일을 확인한 후 원본 위치에 남은 파일을 영구 삭제합니다. 다시 복사하지 않습니다.', '원본', '대상', '취소', '확인 후 정리'],
};

/** Paths come from the main-process journal, never from the requesting page. */
export function moveCleanupPrompt(locale: string, source: string, target: string): MessageBoxOptions {
  const language = locale.toLowerCase();
  const key = language.startsWith('zh') ? (/tw|hk|hant/.test(language) ? 'zh-TW' : 'zh')
    : language.startsWith('ja') ? 'ja' : language.startsWith('ko') ? 'ko' : 'en';
  const [message, warning, from, to, ...buttons] = messages[key];
  const display = (file: string) => file.replace(/[\r\n\u202a-\u202e\u2066-\u2069]/g, '�');
  const detail = [warning, '', from, display(source), to, display(target)].join('\n');
  return { type: 'warning', title: 'WhaleTag', message, detail, buttons, defaultId: 0, cancelId: 0, noLink: true };
}
