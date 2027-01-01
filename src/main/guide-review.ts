import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { MessageBoxOptions } from 'electron';
import type { LegacyGuideReview } from '../shared/ipc-types';
import { LEGACY_SAMPLE_FILES, SAMPLE_LOCALES, sampleLocaleFor, samplePackFor } from '../shared/sample-library';
import { getRawAllowedRoots, isConfiguredRoot } from './allowed-roots';
import { isKnownRoot } from './known-roots';
import { foldPath } from './path-fold';
import { inspectLegacyGuide, type GuideCandidate } from './sample-guide-migration';

const messages = {
  en: ['Remove the old guide name?', 'Both names point to one file. This link has no migration record. Only proceed if you recognize it. Tags and descriptions will be preserved at the retained path.', 'Remove', 'Keep', 'Cancel', 'Remove old name'],
  zh: ['移除旧说明的文件名？', '两个名称指向同一文件。没有找到迁移记录，请确认这是要清理的旧说明。标签和说明会保留在新位置。', '移除', '保留', '取消', '移除旧名称'],
  'zh-TW': ['移除舊說明的檔名？', '兩個名稱指向同一個檔案。找不到遷移記錄，請確認這是要清理的舊說明。標籤和說明會保留在新位置。', '移除', '保留', '取消', '移除舊名稱'],
  ja: ['古いガイドのファイル名を削除しますか？', '2 つの名前は同じファイルを指しています。移行記録がないため、対象を確認してください。タグと説明は新しい場所に残ります。', '削除', '保持', 'キャンセル', '古い名前を削除'],
  ko: ['이전 안내서 이름을 삭제할까요?', '두 이름은 같은 파일을 가리킵니다. 이전 기록이 없으므로 대상이 맞는지 확인하세요. 태그와 설명은 새 위치에 유지됩니다.', '삭제', '유지', '취소', '이전 이름 삭제'],
};

export function guidePrompt(locale: string, row: LegacyGuideReview): MessageBoxOptions {
  const [message, warning, remove, keep, ...buttons] = messages[sampleLocaleFor(locale)];
  const detail = [warning, '', remove, row.source, '', keep, row.target].join('\n');
  return { title: 'WhaleTag', message, detail, type: 'warning', buttons, noLink: true, cancelId: 0, defaultId: 0 };
}

const ttl = 5 * 60_000;

/** One instance per requesting webContents. Never accept a location, file
 * identity, metadata or confirmation decision over the renderer bridge. */
export class GuideReviewSession {
  private tickets = new Map<string, GuideCandidate>();
  private expires = 0;

  async list(): Promise<LegacyGuideReview[]> {
    const tickets = this.tickets = new Map<string, GuideCandidate>();
    const result: LegacyGuideReview[] = [];
    const seen = new Set<string>();
    for (const root of getRawAllowedRoots()) {
      if (!isKnownRoot(root) || !isConfiguredRoot(root)) continue;
      for (const locale of SAMPLE_LOCALES) {
        const pack = samplePackFor(locale);
        if (foldPath(path.basename(root)) !== foldPath(pack.folderName)) continue;
        for (const { from, to } of LEGACY_SAMPLE_FILES[locale]) {
          const file = pack.files.find((item) => item.path === to);
          const source = path.join(root, from);
          const target = path.join(root, to);
          if (!file || seen.has(foldPath(source))) continue;
          seen.add(foldPath(source));
          try {
            const pair = await inspectLegacyGuide(root, from, file);
            if (!pair) continue;
            if (!pair.adopt || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(source + target)) {
              result.push({ ...pair.row, reason: pair.row.reason ?? 'unsafe' });
              continue;
            }
            const token = randomBytes(32).toString('hex');
            tickets.set(token, pair);
            result.push({ ...pair.row, token });
          } catch (error) {
            console.warn('[onboarding] cannot review legacy guide', error);
            result.push({ source, target, reason: 'unsafe' });
          }
        }
      }
    }
    if (this.tickets !== tickets) return [];
    this.expires = performance.now() + ttl;
    return result;
  }

  async confirm(token: string, ask: (row: LegacyGuideReview) => Promise<boolean>) {
    const tickets = this.tickets;
    const pair = tickets.get(token);
    tickets.delete(token);
    const expired = () => this.tickets !== tickets || performance.now() >= this.expires;
    if (!pair?.verify || !pair.adopt || expired()) return 'changed' as const;
    const valid = () => {
      if (expired()) return false;
      try {
        pair.verify?.();
        return true;
      } catch (error) {
        console.warn('[onboarding] guide review expired', error);
        return false;
      }
    };
    if (!valid()) return 'changed' as const;
    if (!await ask(pair.row)) return 'cancelled' as const;
    if (!valid()) return 'changed' as const;
    await pair.adopt();
    return 'cleaned' as const;
  }
}
