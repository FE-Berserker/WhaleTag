/**
 * Built-in sample library (docs/10 §18): the content "Create sample
 * location" writes (main) and the strings the renderer shows for it.
 *
 * Pure data + pure functions only — this file is imported from main,
 * renderer and tests. No IO, no Electron.
 *
 * Everything the user sees on disk comes from the per-language pack; the
 * renderer only sends a `SampleLocale` hint, so a compromised renderer
 * cannot name a path or a file — it can at most choose one of the built-in
 * packs.
 */

/** Languages with a full content pack. `en` is the fallback for every other UI language. */
export const SAMPLE_LOCALES = ['en', 'zh', 'zh-TW', 'ja', 'ko'] as const;
export type SampleLocale = (typeof SAMPLE_LOCALES)[number];

export interface SampleFile {
  /** Path relative to the sample root, POSIX separators, no leading slash. */
  readonly path: string;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly color?: string;
  readonly description?: string;
}

export interface SamplePack {
  /** On-disk folder name created under the parent the user picked. */
  readonly folderName: string;
  /** Default location name shown in the sidebar. */
  readonly locationName: string;
  readonly files: readonly SampleFile[];
  /**
   * Tags written onto a FOLDER of the sample (stored as its sidecar in the
   * parent's `.whale`). Folder tags apply to everything inside — one of the
   * things the sample demonstrates. Paths are relative like `SampleFile.path`.
   */
  readonly folderTags?: readonly { readonly path: string; readonly tags: readonly string[] }[];
}

/** One locale's UI strings for the sample location (kept out of the i18n JSON so the pack stays one unit). */
export interface SampleLabels {
  readonly projects: string;
  readonly readingList: string;
  readonly ideas: string;
}

export const SAMPLE_LABELS: Record<SampleLocale, SampleLabels> = {
  en: {
    projects: 'Projects',
    readingList: 'Reading list',
    ideas: 'Ideas',
  },
  zh: {
    projects: '项目',
    readingList: '待读',
    ideas: '灵感',
  },
  'zh-TW': {
    projects: '專案',
    readingList: '待讀',
    ideas: '靈感',
  },
  ja: {
    projects: 'プロジェクト',
    readingList: '読みたい',
    ideas: 'アイデア',
  },
  ko: {
    projects: '프로젝트',
    readingList: '읽을 목록',
    ideas: '아이디어',
  },
};

const PALETTE: Record<string, string> = {
  red: '#e5484d',
  orange: '#f76b15',
  yellow: '#ffb224',
  green: '#30a46c',
  blue: '#0090ff',
  purple: '#8e4ec6',
  pink: '#e93d82',
  gray: '#8d8d8d',
};

function illustration(title: string, a: string, b: string, c: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400" role="img" aria-label="${title}">`,
    `  <title>${title}</title>`,
    `  <defs>`,
    `    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`,
    `      <stop offset="0" stop-color="${a}"/>`,
    `      <stop offset="0.55" stop-color="${b}"/>`,
    `      <stop offset="1" stop-color="${c}"/>`,
    `    </linearGradient>`,
    `  </defs>`,
    `  <rect width="640" height="400" fill="url(#g)"/>`,
    `  <circle cx="500" cy="110" r="150" fill="#ffffff" opacity="0.18"/>`,
    `  <circle cx="150" cy="330" r="190" fill="#000000" opacity="0.12"/>`,
    `  <path d="M0 290 C 160 230, 300 350, 640 250 L640 400 L0 400 Z" fill="#ffffff" opacity="0.22"/>`,
    `</svg>`,
    '',
  ].join('\n');
}

const en: SamplePack = {
  folderName: 'WhaleTag Sample',
  locationName: 'WhaleTag Sample',
  folderTags: [{ path: 'Projects/Apollo', tags: ['sample', 'project', 'apollo'] }],
  files: [
    {
      path: 'Welcome.md',
      content: [
        '# Welcome to WhaleTag',
        '',
        'This folder is a sample location. Nothing here is special: it is an ordinary folder on your disk, and WhaleTag stores its tags and notes in a hidden `.whale` folder next to the files.',
        '',
        '## Things to try',
        '',
        '1. Select this file and look at the **Properties tray** — its tags live there. Add a tag of your own.',
        '2. Drag a file from the sidebar tag list onto a file to tag it.',
        '3. Switch the view in the toolbar: list, grid, gallery. Then open the **Task board** to see the workflow stages.',
        '4. Type `sample` into the search box and save the search as a smart collection.',
        '5. Double-click any file to open it in the built-in viewer.',
        '',
        'When you are done, remove this location from the sidebar (right-click → Remove). Your files are never touched — WhaleTag only writes inside `.whale`.',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started', 'completed'],
      color: PALETTE.green,
      description: 'Start here. A five-minute tour of locations, tags, views and search.',
    },
    {
      path: 'How tags work.md',
      content: [
        '# How tags work',
        '',
        '- **Plain tags** are free words. Use them for topics, people, status — anything.',
        '- **Smart tags** have a meaning: star ratings (`1star`–`5star`), workflow stages, priority quadrants and dates. They get their own colour and can drive the Task board, the Matrix and reminders.',
        '- **Tags on a folder** apply to everything inside it, so you can tag a whole project at once.',
        '',
        'Tags are stored in `.whale/wsm.json` and `.whale/<file>.wsd.json` files. Move or rename a file in WhaleTag and its tags follow; do it in another file manager and WhaleTag still recognises the file by its content hash.',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started'],
      color: PALETTE.blue,
      description: 'Plain tags vs smart tags, folder tags, and where tags are stored.',
    },
    {
      path: 'Projects/Apollo/Notes.md',
      content: [
        '# Apollo — working notes',
        '',
        'A project folder. The folder itself carries the `apollo` tag, so every file inside shows up when you filter by it.',
        '',
        '## Next steps',
        '',
        '- [ ] Review the launch checklist',
        '- [x] Collect feedback from the beta group',
        '- [ ] Draft the announcement',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'in-progress', '4star'],
      color: PALETTE.orange,
      description: 'Active project: in progress, four stars.',
    },
    {
      path: 'Projects/Apollo/Mood board.svg',
      content: illustration('Apollo mood board', '#ff9a9e', '#fad0c4', '#fbc2eb'),
      tags: ['sample', 'project', 'in-progress'],
      color: PALETTE.pink,
    },
    {
      path: 'Projects/Apollo/Archive/Old brief.md',
      content: [
        '# Apollo — original brief (archived)',
        '',
        'Superseded by the current plan. Kept for reference only; the `abandoned` stage keeps it out of the Task board.',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'abandoned'],
      color: PALETTE.gray,
    },
    {
      path: 'Projects/Phoenix/Phoenix plan.md',
      content: [
        '# Phoenix — plan',
        '',
        'Status: planned. Nothing started yet — this one shows up in the first column of the Task board.',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'planned'],
      color: PALETTE.purple,
    },
    {
      path: 'Reading list/Articles.md',
      content: [
        '# Articles to read',
        '',
        '- The benefits of local-first software',
        '- How content-addressed storage works',
        '- A field guide to SQLite FTS5',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '5star'],
      color: PALETTE.yellow,
      description: 'Five stars: read this first.',
    },
    {
      path: 'Reading list/Papers.md',
      content: [
        '# Papers',
        '',
        '- CRDTs: The Hard Parts',
        '- The Tail at Scale',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '3star'],
      color: PALETTE.yellow,
    },
    {
      path: 'Reading list/Bookmarks.md',
      content: [
        '# Bookmarks',
        '',
        '- https://electronjs.org/docs/latest/',
        '- https://react.dev/',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', 'not-started'],
      color: PALETTE.yellow,
    },
    {
      path: 'Ideas/Weekend trip.md',
      content: [
        '# Weekend trip',
        '',
        '- Rent a cabin by the lake',
        '- Check the weather forecast on Friday',
        '- Bring the camera',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'urgent-important'],
      color: PALETTE.red,
      description: 'Urgent and important: lives in the top-left quadrant of the Matrix.',
    },
    {
      path: 'Ideas/Sketch.svg',
      content: illustration('Sketch', '#a18cd1', '#fbc2eb', '#8ec5fc'),
      tags: ['sample', 'idea'],
      color: PALETTE.blue,
    },
    {
      path: 'Ideas/App ideas.md',
      content: [
        '# App ideas',
        '',
        '- A command palette that learns my most-used files',
        '- Weekly digest of what changed in my library',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'noturgent-important'],
      color: PALETTE.blue,
    },
  ],
};

const zh: SamplePack = {
  folderName: 'WhaleTag 示例',
  locationName: 'WhaleTag 示例',
  folderTags: [{ path: '项目/阿波罗', tags: ['sample', 'project', 'apollo'] }],
  files: [
    {
      path: '欢迎.md',
      content: [
        '# 欢迎使用 WhaleTag',
        '',
        '这个文件夹是一个示例位置。它没有任何特别之处：就是磁盘上的一个普通文件夹，WhaleTag 把标签和备注存在旁边的隐藏 `.whale` 文件夹里。',
        '',
        '## 可以试试这些',
        '',
        '1. 选中这个文件，看看**属性托盘**——它的标签就在那里。再加一个你自己的标签。',
        '2. 从侧边栏的标签列表把一个标签拖到文件上。',
        '3. 在工具栏切换视图：列表、网格、画廊。再打开**任务看板**看看工作流阶段。',
        '4. 在搜索框输入 `sample`，再把搜索保存为智能集合。',
        '5. 双击任意文件，用内置查看器打开它。',
        '',
        '体验完之后，从侧边栏移除这个位置即可（右键 → 移除）。你的文件不会被改动——WhaleTag 只在 `.whale` 里写入。',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started', 'completed'],
      color: PALETTE.green,
      description: '从这里开始。五分钟了解位置、标签、视图和搜索。',
    },
    {
      path: '标签是怎么回事.md',
      content: [
        '# 标签是怎么回事',
        '',
        '- **普通标签**是自由的词。主题、人物、状态——什么都可以。',
        '- **智能标签**有特定含义：星级评分（`1star`–`5star`）、工作流阶段、优先级象限和日期。它们有专属颜色，还能驱动任务看板、矩阵和提醒。',
        '- **文件夹上的标签**会应用到里面的所有内容，可以一次给整个项目打标。',
        '',
        '标签保存在 `.whale/wsm.json` 和 `.whale/<文件>.wsd.json` 里。在 WhaleTag 里移动或重命名文件，标签会跟着走；用别的文件管理器操作，WhaleTag 也能凭内容哈希认出它。',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started'],
      color: PALETTE.blue,
      description: '普通标签与智能标签、文件夹标签，以及标签存在哪里。',
    },
    {
      path: '项目/阿波罗/笔记.md',
      content: [
        '# 阿波罗 — 工作笔记',
        '',
        '一个项目文件夹。文件夹本身带有 `apollo` 标签，所以里面的每个文件在按它筛选时都会出现。',
        '',
        '## 下一步',
        '',
        '- [ ] 过一遍发布检查清单',
        '- [x] 收集测试组的反馈',
        '- [ ] 起草公告',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'in-progress', '4star'],
      color: PALETTE.orange,
      description: '进行中的项目：四星。',
    },
    {
      path: '项目/阿波罗/情绪板.svg',
      content: illustration('阿波罗情绪板', '#ff9a9e', '#fad0c4', '#fbc2eb'),
      tags: ['sample', 'project', 'in-progress'],
      color: PALETTE.pink,
    },
    {
      path: '项目/阿波罗/归档/旧简报.md',
      content: [
        '# 阿波罗 — 原始简报（已归档）',
        '',
        '已被当前计划取代。仅供查阅；`abandoned` 阶段让它不出现在任务看板上。',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'abandoned'],
      color: PALETTE.gray,
    },
    {
      path: '项目/凤凰/凤凰计划.md',
      content: [
        '# 凤凰 — 计划',
        '',
        '状态：已规划。还没开始——它会出现在任务看板的第一列。',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'planned'],
      color: PALETTE.purple,
    },
    {
      path: '待读/文章.md',
      content: [
        '# 要读的文章',
        '',
        '- 本地优先软件的好处',
        '- 内容寻址存储是如何工作的',
        '- SQLite FTS5 实战指南',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '5star'],
      color: PALETTE.yellow,
      description: '五星：先读这个。',
    },
    {
      path: '待读/论文.md',
      content: [
        '# 论文',
        '',
        '- CRDTs: The Hard Parts',
        '- The Tail at Scale',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '3star'],
      color: PALETTE.yellow,
    },
    {
      path: '待读/书签.md',
      content: [
        '# 书签',
        '',
        '- https://electronjs.org/docs/latest/',
        '- https://react.dev/',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', 'not-started'],
      color: PALETTE.yellow,
    },
    {
      path: '灵感/周末出游.md',
      content: [
        '# 周末出游',
        '',
        '- 湖边租一间小屋',
        '- 周五看天气预报',
        '- 带上相机',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'urgent-important'],
      color: PALETTE.red,
      description: '紧急且重要：位于矩阵的左上象限。',
    },
    {
      path: '灵感/草图.svg',
      content: illustration('草图', '#a18cd1', '#fbc2eb', '#8ec5fc'),
      tags: ['sample', 'idea'],
      color: PALETTE.blue,
    },
    {
      path: '灵感/应用点子.md',
      content: [
        '# 应用点子',
        '',
        '- 一个会学习我最常用文件的命令面板',
        '- 每周汇总库里发生了什么变化',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'noturgent-important'],
      color: PALETTE.blue,
    },
  ],
};

const zhTW: SamplePack = {
  folderName: 'WhaleTag 範例',
  locationName: 'WhaleTag 範例',
  folderTags: [{ path: '專案/阿波羅', tags: ['sample', 'project', 'apollo'] }],
  files: [
    {
      path: '歡迎.md',
      content: [
        '# 歡迎使用 WhaleTag',
        '',
        '這個資料夾是一個範例位置。它沒有任何特別之處：就是磁碟上的一個普通資料夾，WhaleTag 把標籤和備註存在旁邊的隱藏 `.whale` 資料夾裡。',
        '',
        '## 可以試試這些',
        '',
        '1. 選取這個檔案，看看**屬性匣**——它的標籤就在那裡。再加一個你自己的標籤。',
        '2. 從側邊欄的標籤清單把一個標籤拖到檔案上。',
        '3. 在工具列切換檢視：清單、格狀、圖庫。再開啟**任務看板**看看工作流階段。',
        '4. 在搜尋框輸入 `sample`，再把搜尋儲存為智慧集合。',
        '5. 雙擊任意檔案，用內建檢視器開啟它。',
        '',
        '體驗完之後，從側邊欄移除這個位置即可（右鍵 → 移除）。你的檔案不會被改動——WhaleTag 只在 `.whale` 裡寫入。',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started', 'completed'],
      color: PALETTE.green,
      description: '從這裡開始。五分鐘了解位置、標籤、檢視和搜尋。',
    },
    {
      path: '標籤是怎麼回事.md',
      content: [
        '# 標籤是怎麼回事',
        '',
        '- **一般標籤**是自由的詞。主題、人物、狀態——什麼都可以。',
        '- **智慧標籤**有特定含義：星級評分（`1star`–`5star`）、工作流階段、優先級象限和日期。它們有專屬顏色，還能驅動任務看板、矩陣和提醒。',
        '- **資料夾上的標籤**會套用到裡面的所有內容，可以一次給整個專案打標籤。',
        '',
        '標籤保存在 `.whale/wsm.json` 和 `.whale/<檔案>.wsd.json` 裡。在 WhaleTag 裡移動或重新命名檔案，標籤會跟著走；用別的檔案管理員操作，WhaleTag 也能憑內容雜湊認出它。',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started'],
      color: PALETTE.blue,
      description: '一般標籤與智慧標籤、資料夾標籤，以及標籤存在哪裡。',
    },
    {
      path: '專案/阿波羅/筆記.md',
      content: [
        '# 阿波羅 — 工作筆記',
        '',
        '一個專案資料夾。資料夾本身帶有 `apollo` 標籤，所以裡面的每個檔案在按它篩選時都會出現。',
        '',
        '## 下一步',
        '',
        '- [ ] 過一遍發布檢查清單',
        '- [x] 收集測試組的回饋',
        '- [ ] 起草公告',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'in-progress', '4star'],
      color: PALETTE.orange,
      description: '進行中的專案：四星。',
    },
    {
      path: '專案/阿波羅/情緒板.svg',
      content: illustration('阿波羅情緒板', '#ff9a9e', '#fad0c4', '#fbc2eb'),
      tags: ['sample', 'project', 'in-progress'],
      color: PALETTE.pink,
    },
    {
      path: '專案/阿波羅/封存/舊簡報.md',
      content: [
        '# 阿波羅 — 原始簡報（已封存）',
        '',
        '已被目前的計畫取代。僅供查閱；`abandoned` 階段讓它不出現在任務看板上。',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'abandoned'],
      color: PALETTE.gray,
    },
    {
      path: '專案/鳳凰/鳳凰計畫.md',
      content: [
        '# 鳳凰 — 計畫',
        '',
        '狀態：已規劃。還沒開始——它會出現在任務看板的第一欄。',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'planned'],
      color: PALETTE.purple,
    },
    {
      path: '待讀/文章.md',
      content: [
        '# 要讀的文章',
        '',
        '- 本地優先軟體的好處',
        '- 內容定址儲存是如何運作的',
        '- SQLite FTS5 實戰指南',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '5star'],
      color: PALETTE.yellow,
      description: '五星：先讀這個。',
    },
    {
      path: '待讀/論文.md',
      content: [
        '# 論文',
        '',
        '- CRDTs: The Hard Parts',
        '- The Tail at Scale',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '3star'],
      color: PALETTE.yellow,
    },
    {
      path: '待讀/書籤.md',
      content: [
        '# 書籤',
        '',
        '- https://electronjs.org/docs/latest/',
        '- https://react.dev/',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', 'not-started'],
      color: PALETTE.yellow,
    },
    {
      path: '靈感/週末出遊.md',
      content: [
        '# 週末出遊',
        '',
        '- 湖邊租一間小屋',
        '- 週五看天氣預報',
        '- 帶上相機',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'urgent-important'],
      color: PALETTE.red,
      description: '緊急且重要：位於矩陣的左上象限。',
    },
    {
      path: '靈感/草圖.svg',
      content: illustration('草圖', '#a18cd1', '#fbc2eb', '#8ec5fc'),
      tags: ['sample', 'idea'],
      color: PALETTE.blue,
    },
    {
      path: '靈感/應用點子.md',
      content: [
        '# 應用點子',
        '',
        '- 一個會學習我最常用檔案的命令面板',
        '- 每週彙整庫裡發生了什麼變化',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'noturgent-important'],
      color: PALETTE.blue,
    },
  ],
};

function jaPack(): SamplePack {
  return {
    folderName: 'WhaleTag サンプル',
    locationName: 'WhaleTag サンプル',
    folderTags: [{ path: 'プロジェクト/アポロ', tags: ['sample', 'project', 'apollo'] }],
    files: [
      {
        path: 'ようこそ.md',
        content: [
          '# WhaleTag へようこそ',
          '',
          'このフォルダはサンプル場所です。特別なものは何もなく、ディスク上の普通のフォルダです。WhaleTag はタグとメモを、ファイルの横にある隠しフォルダ `.whale` に保存します。',
          '',
          '## 試してみること',
          '',
          '1. このファイルを選択し、**プロパティトレイ** を見てください。タグはそこに表示されます。自分のタグを追加してみましょう。',
          '2. サイドバーのタグ一覧から、タグをファイルにドラッグします。',
          '3. ツールバーで表示を切り替えます：リスト、グリッド、ギャラリー。次に **タスクボード** を開いてワークフロー段階を確認します。',
          '4. 検索ボックスに `sample` と入力し、検索をスマートコレクションとして保存します。',
          '5. ファイルをダブルクリックして、内蔵ビューアで開きます。',
          '',
          '試し終わったら、サイドバーからこの場所を削除してください（右クリック → 削除）。ファイルは決して変更されません。WhaleTag が書き込むのは `.whale` の中だけです。',
          '',
        ].join('\n'),
        tags: ['sample', 'getting-started', 'completed'],
        color: PALETTE.green,
        description: 'ここから始めましょう。場所・タグ・表示・検索の 5 分間ツアー。',
      },
      {
        path: 'タグの仕組み.md',
        content: [
          '# タグの仕組み',
          '',
          '- **通常のタグ** は自由な言葉です。トピック、人物、状態など、何でも使えます。',
          '- **スマートタグ** には意味があります：星評価（`1star`–`5star`）、ワークフロー段階、優先度の象限、日付。専用の色が付き、タスクボード、マトリクス、リマインダーを動かします。',
          '- **フォルダのタグ** は中のすべてに適用されるので、プロジェクト全体に一度でタグを付けられます。',
          '',
          'タグは `.whale/wsm.json` と `.whale/<ファイル>.wsd.json` に保存されます。WhaleTag 内でファイルを移動・改名するとタグは付いていきます。他のファイルマネージャーで操作しても、WhaleTag は内容ハッシュでファイルを認識します。',
          '',
        ].join('\n'),
        tags: ['sample', 'getting-started'],
        color: PALETTE.blue,
        description: '通常タグとスマートタグ、フォルダタグ、タグの保存先。',
      },
      {
        path: 'プロジェクト/アポロ/ノート.md',
        content: [
          '# アポロ — 作業ノート',
          '',
          'プロジェクトフォルダです。フォルダ自体に `apollo` タグが付いているので、中のすべてのファイルがそのタグで表示されます。',
          '',
          '## 次のステップ',
          '',
          '- [ ] リリースチェックリストを確認',
          '- [x] ベータグループのフィードバックを収集',
          '- [ ] 発表案を起草',
          '',
        ].join('\n'),
        tags: ['sample', 'project', 'in-progress', '4star'],
        color: PALETTE.orange,
        description: '進行中のプロジェクト：星 4 つ。',
      },
      {
        path: 'プロジェクト/アポロ/ムードボード.svg',
        content: illustration('アポロ ムードボード', '#ff9a9e', '#fad0c4', '#fbc2eb'),
        tags: ['sample', 'project', 'in-progress'],
        color: PALETTE.pink,
      },
      {
        path: 'プロジェクト/アポロ/アーカイブ/旧ブリーフ.md',
        content: [
          '# アポロ — 元のブリーフ（アーカイブ）',
          '',
          '現在の計画に取って代わられました。参照用に保持しています。`abandoned` 段階によりタスクボードには表示されません。',
          '',
        ].join('\n'),
        tags: ['sample', 'project', 'abandoned'],
        color: PALETTE.gray,
      },
      {
        path: 'プロジェクト/フェニックス/フェニックス計画.md',
        content: [
          '# フェニックス — 計画',
          '',
          '状態：計画済み。まだ何も始まっていません。タスクボードの最初の列に表示されます。',
          '',
        ].join('\n'),
        tags: ['sample', 'project', 'planned'],
        color: PALETTE.purple,
      },
      {
        path: '読みたい/記事.md',
        content: [
          '# 読むべき記事',
          '',
          '- ローカルファーストソフトウェアの利点',
          '- コンテンツアドレス方式ストレージの仕組み',
          '- SQLite FTS5 実践ガイド',
          '',
        ].join('\n'),
        tags: ['sample', 'reading', '5star'],
        color: PALETTE.yellow,
        description: '星 5 つ：まずこれを読む。',
      },
      {
        path: '読みたい/論文.md',
        content: [
          '# 論文',
          '',
          '- CRDTs: The Hard Parts',
          '- The Tail at Scale',
          '',
        ].join('\n'),
        tags: ['sample', 'reading', '3star'],
        color: PALETTE.yellow,
      },
      {
        path: '読みたい/ブックマーク.md',
        content: [
          '# ブックマーク',
          '',
          '- https://electronjs.org/docs/latest/',
          '- https://react.dev/',
          '',
        ].join('\n'),
        tags: ['sample', 'reading', 'not-started'],
        color: PALETTE.yellow,
      },
      {
        path: 'アイデア/週末の旅.md',
        content: [
          '# 週末の旅',
          '',
          '- 湖のほとりのキャビンを借りる',
          '- 金曜日に天気予報を確認',
          '- カメラを持っていく',
          '',
        ].join('\n'),
        tags: ['sample', 'idea', 'urgent-important'],
        color: PALETTE.red,
        description: '緊急かつ重要：マトリクスの左上の象限に入ります。',
      },
      {
        path: 'アイデア/スケッチ.svg',
        content: illustration('スケッチ', '#a18cd1', '#fbc2eb', '#8ec5fc'),
        tags: ['sample', 'idea'],
        color: PALETTE.blue,
      },
      {
        path: 'アイデア/アプリのアイデア.md',
        content: [
          '# アプリのアイデア',
          '',
          '- よく使うファイルを学習するコマンドパレット',
          '- ライブラリの変化を週次でまとめるダイジェスト',
          '',
        ].join('\n'),
        tags: ['sample', 'idea', 'noturgent-important'],
        color: PALETTE.blue,
      },
    ],
  };
}

const ko: SamplePack = {
  folderName: 'WhaleTag 예제',
  locationName: 'WhaleTag 예제',
  folderTags: [{ path: '프로젝트/아폴로', tags: ['sample', 'project', 'apollo'] }],
  files: [
    {
      path: '환영합니다.md',
      content: [
        '# WhaleTag에 오신 것을 환영합니다',
        '',
        '이 폴더는 예제 위치입니다. 특별한 것은 없습니다. 디스크의 평범한 폴더이며, WhaleTag는 태그와 메모를 파일 옆의 숨겨진 `.whale` 폴더에 저장합니다.',
        '',
        '## 해볼 일',
        '',
        '1. 이 파일을 선택하고 **속성 트레이**를 확인하세요. 태그가 거기에 표시됩니다. 직접 태그를 추가해 보세요.',
        '2. 사이드바의 태그 목록에서 태그를 파일로 끌어다 놓습니다.',
        '3. 도구 모음에서 보기를 전환합니다: 목록, 격자, 갤러리. 그런 다음 **작업 보드**를 열어 워크플로 단계를 확인합니다.',
        '4. 검색 상자에 `sample`을 입력하고 검색을 스마트 컬렉션으로 저장합니다.',
        '5. 파일을 두 번 클릭하여 내장 뷰어로 엽니다.',
        '',
        '다 익혔으면 사이드바에서 이 위치를 제거하세요(우클릭 → 제거). 파일은 절대 변경되지 않습니다. WhaleTag는 `.whale` 안에만 기록합니다.',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started', 'completed'],
      color: PALETTE.green,
      description: '여기서 시작하세요. 위치, 태그, 보기, 검색을 5분 안에 둘러봅니다.',
    },
    {
      path: '태그는 어떻게 동작하나요.md',
      content: [
        '# 태그는 어떻게 동작하나요',
        '',
        '- **일반 태그**는 자유로운 단어입니다. 주제, 사람, 상태 등 무엇이든 가능합니다.',
        '- **스마트 태그**에는 의미가 있습니다: 별점(`1star`–`5star`), 워크플로 단계, 우선순위 사분면, 날짜. 전용 색상이 있으며 작업 보드, 매트릭스, 알림을 움직입니다.',
        '- **폴더의 태그**는 안의 모든 항목에 적용되므로 프로젝트 전체에 한 번에 태그를 붙일 수 있습니다.',
        '',
        '태그는 `.whale/wsm.json`과 `.whale/<파일>.wsd.json`에 저장됩니다. WhaleTag에서 파일을 이동하거나 이름을 바꾸면 태그도 따라갑니다. 다른 파일 관리자로 조작해도 WhaleTag는 내용 해시로 파일을 알아봅니다.',
        '',
      ].join('\n'),
      tags: ['sample', 'getting-started'],
      color: PALETTE.blue,
      description: '일반 태그와 스마트 태그, 폴더 태그, 태그가 저장되는 곳.',
    },
    {
      path: '프로젝트/아폴로/노트.md',
      content: [
        '# 아폴로 — 작업 노트',
        '',
        '프로젝트 폴더입니다. 폴더 자체에 `apollo` 태그가 있어 안의 모든 파일이 그 태그로 표시됩니다.',
        '',
        '## 다음 단계',
        '',
        '- [ ] 릴리스 체크리스트 검토',
        '- [x] 베타 그룹의 피드백 수집',
        '- [ ] 공지 초안 작성',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'in-progress', '4star'],
      color: PALETTE.orange,
      description: '진행 중인 프로젝트: 별 4개.',
    },
    {
      path: '프로젝트/아폴로/무드보드.svg',
      content: illustration('아폴로 무드보드', '#ff9a9e', '#fad0c4', '#fbc2eb'),
      tags: ['sample', 'project', 'in-progress'],
      color: PALETTE.pink,
    },
    {
      path: '프로젝트/아폴로/보관함/이전 브리프.md',
      content: [
        '# 아폴로 — 원래 브리프(보관됨)',
        '',
        '현재 계획이 대체했습니다. 참고용으로만 보관합니다. `abandoned` 단계 때문에 작업 보드에는 표시되지 않습니다.',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'abandoned'],
      color: PALETTE.gray,
    },
    {
      path: '프로젝트/피닉스/피닉스 계획.md',
      content: [
        '# 피닉스 — 계획',
        '',
        '상태: 계획됨. 아직 시작하지 않았습니다. 작업 보드의 첫 번째 열에 표시됩니다.',
        '',
      ].join('\n'),
      tags: ['sample', 'project', 'planned'],
      color: PALETTE.purple,
    },
    {
      path: '읽을 목록/글.md',
      content: [
        '# 읽을 글',
        '',
        '- 로컬 우선 소프트웨어의 장점',
        '- 콘텐츠 주소 저장소는 어떻게 동작하는가',
        '- SQLite FTS5 실전 가이드',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '5star'],
      color: PALETTE.yellow,
      description: '별 5개: 이것부터 읽으세요.',
    },
    {
      path: '읽을 목록/논문.md',
      content: [
        '# 논문',
        '',
        '- CRDTs: The Hard Parts',
        '- The Tail at Scale',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', '3star'],
      color: PALETTE.yellow,
    },
    {
      path: '읽을 목록/책갈피.md',
      content: [
        '# 책갈피',
        '',
        '- https://electronjs.org/docs/latest/',
        '- https://react.dev/',
        '',
      ].join('\n'),
      tags: ['sample', 'reading', 'not-started'],
      color: PALETTE.yellow,
    },
    {
      path: '아이디어/주말 여행.md',
      content: [
        '# 주말 여행',
        '',
        '- 호숫가 오두막 대여',
        '- 금요일에 일기예보 확인',
        '- 카메라 챙기기',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'urgent-important'],
      color: PALETTE.red,
      description: '긴급하고 중요: 매트릭스의 왼쪽 위 사분면에 위치합니다.',
    },
    {
      path: '아이디어/스케치.svg',
      content: illustration('스케치', '#a18cd1', '#fbc2eb', '#8ec5fc'),
      tags: ['sample', 'idea'],
      color: PALETTE.blue,
    },
    {
      path: '아이디어/앱 아이디어.md',
      content: [
        '# 앱 아이디어',
        '',
        '- 자주 쓰는 파일을 학습하는 명령 팔레트',
        '- 라이브러리의 변화를 주 단위로 정리하는 다이제스트',
        '',
      ].join('\n'),
      tags: ['sample', 'idea', 'noturgent-important'],
      color: PALETTE.blue,
    },
  ],
};

const PACKS: Record<SampleLocale, SamplePack> = { en, zh, 'zh-TW': zhTW, ja: jaPack(), ko };

export function isSampleLocale(value: unknown): value is SampleLocale {
  return typeof value === 'string' && (SAMPLE_LOCALES as readonly string[]).includes(value);
}

/**
 * Resolve a UI language tag to a pack locale: exact match, else the base
 * language, with the Chinese region variants routed by script — TW / HK / MO
 * (or a `Hant` script subtag) pick the Traditional pack, everything else
 * (CN, SG, `Hans`) the Simplified one. Anything unknown falls back to `en`.
 */
function resolveSampleLocale(language: string | undefined | null): SampleLocale {
  if (isSampleLocale(language)) return language;
  if (typeof language !== 'string') return 'en';
  const [base, sub = ''] = language.toLowerCase().split(/[-_]/);
  if (base === 'zh') {
    return ['tw', 'hk', 'mo', 'hant'].includes(sub) ? 'zh-TW' : 'zh';
  }
  return isSampleLocale(base) ? base : 'en';
}

/** Resolve the UI language to a pack (see `resolveSampleLocale`). */
export function samplePackFor(language: string | undefined | null): SamplePack {
  return PACKS[resolveSampleLocale(language)];
}

/** The locale a UI language resolves to (see `resolveSampleLocale`). */
export function sampleLocaleFor(language: string | undefined | null): SampleLocale {
  return resolveSampleLocale(language);
}

/** UI strings for the sample location, matching the pack's language. */
export function sampleLabelsFor(language: string | undefined | null): SampleLabels {
  return SAMPLE_LABELS[resolveSampleLocale(language)];
}

/**
 * Sanity-check a pack before anything is written: every path must be a
 * relative POSIX path that stays inside the sample root, and no two files
 * may share a path. Returns the problems found (empty = usable).
 */
export function validateSamplePack(pack: SamplePack): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  if (!pack.folderName || /[\\/:*?"<>|]/.test(pack.folderName) || pack.folderName === '.' || pack.folderName === '..') {
    problems.push(`invalid folderName: ${pack.folderName}`);
  }
  const parentDirs = new Set<string>();
  for (const file of pack.files) {
    if (file.path.startsWith('/') || file.path.includes('\\') || file.path.includes('\0')) {
      problems.push(`bad path shape: ${file.path}`);
      continue;
    }
    const parts = file.path.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..')) {
      problems.push(`bad path segment: ${file.path}`);
      continue;
    }
    if (parts[0] === '.whale') {
      problems.push(`file inside .whale: ${file.path}`);
      continue;
    }
    if (seen.has(file.path)) problems.push(`duplicate path: ${file.path}`);
    seen.add(file.path);
    parentDirs.add(parts.slice(0, -1).join('/'));
    if (file.path.toLowerCase().endsWith('.wsd.json') || file.path.toLowerCase().endsWith('.wsm.json')) {
      problems.push(`reserved sidecar name: ${file.path}`);
    }
  }
  for (const folder of pack.folderTags ?? []) {
    if (
      folder.path.startsWith('/') ||
      folder.path.includes('\\') ||
      folder.path.split('/').some((p) => p === '' || p === '.' || p === '..')
    ) {
      problems.push(`bad folderTags path: ${folder.path}`);
    } else if (!parentDirs.has(folder.path)) {
      problems.push(`folderTags path is not a folder of the sample: ${folder.path}`);
    }
    if (folder.tags.length === 0 || folder.tags.some((t) => typeof t !== 'string' || t.trim() === '')) {
      problems.push(`folderTags needs non-empty tags: ${folder.path}`);
    }
  }
  return problems;
}

/**
 * Earlier layouts: where an older build wrote a file that the pack now keeps
 * elsewhere (same name and content). "Update sample content" (docs/10 §18)
 * moves such a copy instead of writing a second one, so a library created by
 * the old build ends up identical to a fresh one — except for files the user
 * edited or deleted, which are theirs.
 */
export interface LegacySampleFile {
  /** Old path, relative POSIX like `SampleFile.path`. */
  readonly from: string;
  /** The pack file's current path. */
  readonly to: string;
}

export const LEGACY_SAMPLE_FILES: Readonly<Record<SampleLocale, readonly LegacySampleFile[]>> = {
  en: [
    { from: 'Getting started/Welcome.md', to: 'Welcome.md' },
    { from: 'Getting started/How tags work.md', to: 'How tags work.md' },
  ],
  zh: [
    { from: '入门/欢迎.md', to: '欢迎.md' },
    { from: '入门/标签是怎么回事.md', to: '标签是怎么回事.md' },
  ],
  'zh-TW': [
    { from: '入門/歡迎.md', to: '歡迎.md' },
    { from: '入門/標籤是怎麼回事.md', to: '標籤是怎麼回事.md' },
  ],
  ja: [
    { from: 'はじめに/ようこそ.md', to: 'ようこそ.md' },
    { from: 'はじめに/タグの仕組み.md', to: 'タグの仕組み.md' },
  ],
  ko: [
    { from: '시작하기/환영합니다.md', to: '환영합니다.md' },
    { from: '시작하기/태그는 어떻게 동작하나요.md', to: '태그는 어떻게 동작하나요.md' },
  ],
};

export interface SampleUpgradePlan {
  /** Missing pack files that have an old-layout copy on disk: move it. */
  readonly moves: readonly { readonly file: SampleFile; readonly from: string }[];
  /** Missing pack files with nothing to move: write them. */
  readonly writes: readonly SampleFile[];
}

/**
 * Decide what "update" does on a library that already exists. `has` answers
 * whether a relative path is present in the sample root; the caller proves
 * the content of a `moves[].from` file before moving it.
 */
export function planSampleUpgrade(
  pack: SamplePack,
  locale: SampleLocale,
  has: (relativePath: string) => boolean
): SampleUpgradePlan {
  const moves: { file: SampleFile; from: string }[] = [];
  const writes: SampleFile[] = [];
  const legacy = LEGACY_SAMPLE_FILES[locale];
  for (const file of pack.files) {
    if (has(file.path)) continue;
    const old = legacy.find((entry) => entry.to === file.path);
    if (old && has(old.from)) moves.push({ file, from: old.from });
    else writes.push(file);
  }
  return { moves, writes };
}
