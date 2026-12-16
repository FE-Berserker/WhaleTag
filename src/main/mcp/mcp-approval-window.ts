import path from 'path';
import { app, BrowserWindow } from 'electron';
import type {
  McpApprovalDesktopLabels,
  McpApprovalDesktopPayload,
  McpApprovalRequest,
} from '../../shared/mcp-types';

const EN: McpApprovalDesktopLabels = {
  title: 'WhaleTag — MCP approval',
  heading: 'Approve this MCP operation?',
  intro:
    'An external MCP client is asking to change your files. Review the tool and every full path before allowing this operation.',
  notificationHint:
    'Select this notification to review every full path. No answer within 60 seconds denies the request.',
  toolLabel: 'Tool',
  allow: 'Allow once',
  deny: 'Deny',
  expiresIn: 'Expires in {seconds}s',
  expired: 'This approval request has expired.',
  failed: 'Could not send the answer: ',
};

const ZH_CN: McpApprovalDesktopLabels = {
  title: 'WhaleTag — MCP 审批',
  heading: '允许这次 MCP 操作？',
  intro: '外部 MCP 客户端请求修改你的文件。允许前请核对工具与每一条完整路径。',
  notificationHint: '点击通知查看完整路径；60 秒内未处理将自动拒绝。',
  toolLabel: '工具',
  allow: '仅允许此次',
  deny: '拒绝',
  expiresIn: '剩余 {seconds} 秒',
  expired: '这条审批请求已经超时。',
  failed: '提交审批结果失败：',
};

const ZH_TW: McpApprovalDesktopLabels = {
  title: 'WhaleTag — MCP 審批',
  heading: '允許這次 MCP 操作？',
  intro: '外部 MCP 用戶端請求修改你的檔案。允許前請核對工具與每一條完整路徑。',
  notificationHint: '點擊通知查看完整路徑；60 秒內未處理將自動拒絕。',
  toolLabel: '工具',
  allow: '僅允許此次',
  deny: '拒絕',
  expiresIn: '剩餘 {seconds} 秒',
  expired: '這條審批請求已經逾時。',
  failed: '提交審批結果失敗：',
};

const JA: McpApprovalDesktopLabels = {
  title: 'WhaleTag — MCP 承認',
  heading: 'この MCP 操作を承認しますか？',
  intro:
    '外部 MCP クライアントがファイルの変更を要求しています。承認する前にツールとすべての完全なパスを確認してください。',
  notificationHint:
    '通知を選択してすべての完全なパスを確認してください。60 秒以内に回答がない場合は拒否されます。',
  toolLabel: 'ツール',
  allow: '今回のみ許可',
  deny: '拒否',
  expiresIn: '残り {seconds} 秒',
  expired: 'この承認リクエストは期限切れです。',
  failed: '回答を送信できませんでした: ',
};

const KO: McpApprovalDesktopLabels = {
  title: 'WhaleTag — MCP 승인',
  heading: '이 MCP 작업을 승인하시겠습니까?',
  intro:
    '외부 MCP 클라이언트가 파일 변경을 요청했습니다. 허용하기 전에 도구와 모든 전체 경로를 확인하세요.',
  notificationHint:
    '알림을 선택해 모든 전체 경로를 확인하세요. 60초 안에 응답이 없으면 거부됩니다.',
  toolLabel: '도구',
  allow: '이번만 허용',
  deny: '거부',
  expiresIn: '남은 시간 {seconds}초',
  expired: '이 승인 요청은 만료되었습니다.',
  failed: '응답을 보내지 못했습니다: ',
};

export function labelsForLocale(
  locale: string
): McpApprovalDesktopLabels {
  const normalized = locale.toLowerCase();
  if (normalized.startsWith('zh')) {
    return /tw|hk|hant/.test(normalized) ? ZH_TW : ZH_CN;
  }
  if (normalized.startsWith('ja')) return JA;
  if (normalized.startsWith('ko')) return KO;
  return EN;
}

/**
 * Static, trusted markup only. The request and translations arrive later over
 * IPC and are inserted exclusively with textContent. Never interpolate tool
 * arguments into this string: paths and summaries are untrusted MCP input.
 */
const APPROVAL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WhaleTag — MCP approval</title>
<style>
:root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
body { margin: 0; background: #f6f7f9; color: #191c20; }
main { box-sizing: border-box; max-width: 680px; margin: 0 auto; padding: 28px 30px 24px; }
h1 { margin: 0 0 12px; font-size: 23px; line-height: 1.3; }
#intro { margin: 0 0 22px; color: #4c5560; line-height: 1.55; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 8px 14px; margin: 0 0 18px; }
dt { color: #4c5560; font-weight: 600; }
dd { margin: 0; overflow-wrap: anywhere; font-family: ui-monospace, Consolas, monospace; }
#summary { margin: 0 0 12px; padding: 13px 15px; border: 1px solid #d5dae1; border-radius: 8px; background: #fff; font-size: 16px; line-height: 1.45; overflow-wrap: anywhere; }
#details { box-sizing: border-box; max-height: 270px; overflow: auto; margin: 0; padding: 13px 15px 13px 34px; border: 1px solid #d5dae1; border-radius: 8px; background: #fff; }
#details li { margin: 0 0 8px; overflow-wrap: anywhere; font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 1.45; }
#details li:last-child { margin-bottom: 0; }
#timer { margin: 15px 0; color: #4c5560; font-variant-numeric: tabular-nums; }
#error { margin: 12px 0; padding: 10px 12px; border-radius: 6px; background: #ffebee; color: #a31523; overflow-wrap: anywhere; }
.actions { display: flex; justify-content: flex-end; gap: 12px; margin-top: 20px; }
button { min-width: 110px; padding: 10px 18px; border: 1px solid #aab2bc; border-radius: 7px; background: #fff; color: #191c20; font: inherit; font-weight: 600; cursor: pointer; }
button:focus-visible { outline: 3px solid #3977d4; outline-offset: 2px; }
button:disabled { cursor: default; opacity: .55; }
#allow { border-color: #1665c0; background: #1665c0; color: #fff; }
@media (prefers-color-scheme: dark) {
  body { background: #181b20; color: #edf0f4; }
  #intro, dt, #timer { color: #b5bdc7; }
  #summary, #details { border-color: #414852; background: #23272e; }
  button { border-color: #58616d; background: #2b3038; color: #edf0f4; }
  #allow { border-color: #4b91df; background: #246bb6; }
  #error { background: #491f27; color: #ffb4bd; }
}
</style>
</head>
<body>
<main role="dialog" aria-modal="true" aria-labelledby="heading" aria-describedby="intro">
  <h1 id="heading"></h1>
  <p id="intro"></p>
  <dl><dt id="toolLabel"></dt><dd id="tool"></dd></dl>
  <h2 id="summary"></h2>
  <ul id="details"></ul>
  <p id="timer" role="timer"></p>
  <p id="error" role="alert" hidden></p>
  <div class="actions">
    <button id="deny" type="button" autofocus></button>
    <button id="allow" type="button"></button>
  </div>
</main>
<script>
(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const denyButton = byId('deny');
  const allowButton = byId('allow');
  const errorNode = byId('error');
  let current = null;
  let labels = null;
  let answering = false;

  function put(id, value) {
    byId(id).textContent = value == null ? '' : String(value);
  }

  function disableAnswers(disabled) {
    denyButton.disabled = disabled;
    allowButton.disabled = disabled;
  }

  function showError(message) {
    errorNode.textContent = message;
    errorNode.hidden = false;
  }

  function remainingSeconds() {
    return current ? Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000)) : 0;
  }

  function tick() {
    if (!current || !labels) return;
    const seconds = remainingSeconds();
    put('timer', labels.expiresIn.replace('{seconds}', String(seconds)));
    if (seconds === 0 && !answering) {
      disableAnswers(true);
      showError(labels.expired);
    }
  }

  async function answer(allowed) {
    if (!current || !labels || answering) return;
    if (remainingSeconds() === 0) {
      disableAnswers(true);
      showError(labels.expired);
      return;
    }
    answering = true;
    disableAnswers(true);
    errorNode.hidden = true;
    try {
      const result = await window.mcpApproval.resolve(current.reqId, allowed);
      if (!result || !result.settled) showError(labels.expired);
    } catch (error) {
      answering = false;
      const message = error && error.message ? error.message : String(error);
      showError(labels.failed + message);
      if (remainingSeconds() > 0) disableAnswers(false);
    }
  }

  denyButton.addEventListener('click', () => { void answer(false); });
  allowButton.addEventListener('click', () => { void answer(true); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      void answer(false);
    }
  });

  window.mcpApproval.onRequest((payload) => {
    current = payload.request;
    labels = payload.labels;
    answering = false;
    document.title = labels.title;
    put('heading', labels.heading);
    put('intro', labels.intro);
    put('toolLabel', labels.toolLabel);
    put('tool', current.tool);
    put('summary', current.summary);
    put('deny', labels.deny);
    put('allow', labels.allow);
    errorNode.hidden = true;
    const list = byId('details');
    list.replaceChildren();
    for (const detail of current.details) {
      const item = document.createElement('li');
      item.textContent = detail;
      list.appendChild(item);
    }
    disableAnswers(false);
    denyButton.focus();
    tick();
  });
  setInterval(tick, 1000);
})();
</script>
</body>
</html>`;

const APPROVAL_HTML_URL =
  'data:text/html;charset=utf-8;base64,' +
  Buffer.from(APPROVAL_HTML, 'utf8').toString('base64');

interface ActiveApprovalWindow {
  reqId: string;
  win: BrowserWindow;
  onClosed: (reqId: string) => void;
  dismissed: boolean;
}

let active: ActiveApprovalWindow | null = null;

function destroy(record: ActiveApprovalWindow): void {
  if (!record.win.isDestroyed()) record.win.destroy();
}

function failClosed(record: ActiveApprovalWindow): void {
  if (record.dismissed) return;
  record.dismissed = true;
  if (active === record) active = null;
  record.onClosed(record.reqId);
  destroy(record);
}

/**
 * Show the full-path details only after the user selects the system toast.
 * This is an ordinary parentless window, not an always-on-top interruption.
 * Unlike dialog.showMessageBox, it can still be destroyed by the 60-second
 * approval timeout. The queue guarantees one active request, hence one window.
 */
export function presentMcpApproval(
  request: McpApprovalRequest,
  onClosed: (reqId: string) => void
): void {
  if (active) throw new Error('another MCP desktop approval is already visible');
  const labels = labelsForLocale(app.getLocale());
  const win = new BrowserWindow({
    width: 600,
    height: 640,
    minWidth: 460,
    minHeight: 430,
    show: false,
    modal: false,
    alwaysOnTop: false,
    autoHideMenuBar: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    title: labels.title,
    backgroundColor: '#181b20',
    webPreferences: {
      preload: path.join(__dirname, 'mcp-approval-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  });
  const record: ActiveApprovalWindow = {
    reqId: request.reqId,
    win,
    onClosed,
    dismissed: false,
  };
  active = record;

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.once('closed', () => {
    if (active === record) active = null;
    if (!record.dismissed) {
      record.dismissed = true;
      record.onClosed(record.reqId);
    }
  });
  win.webContents.on('preload-error', () => failClosed(record));
  win.webContents.on('render-process-gone', () => failClosed(record));
  win.webContents.on(
    'did-fail-load',
    (_event, errorCode, _description, _validatedUrl, isMainFrame) => {
      // Aborted navigation is already denied by will-navigate. A real main-
      // frame load failure, missing preload or dead renderer leaves no usable
      // approval surface, so deny immediately instead of showing a dead page.
      if (isMainFrame && errorCode !== -3) failClosed(record);
    }
  );
  win.webContents.once('did-finish-load', () => {
    if (record.dismissed || win.isDestroyed()) return;
    const payload: McpApprovalDesktopPayload = { request, labels };
    win.webContents.send('mcp:approvalWindowRequest', payload);
  });
  win.once('ready-to-show', () => {
    if (record.dismissed || win.isDestroyed()) return;
    win.show();
    win.focus();
    if (!win.isFocused()) win.flashFrame(true);
  });
  win.once('focus', () => win.flashFrame(false));
  void win.loadURL(APPROVAL_HTML_URL).catch(() => failClosed(record));
}

/** Close after allow/deny/timeout on either approval surface. */
export function dismissMcpApproval(reqId: string): void {
  if (!active || active.reqId !== reqId) return;
  const record = active;
  active = null;
  record.dismissed = true;
  destroy(record);
}

/** Keep approval chrome out of the app-window broadcast/location routing. */
export function isMcpApprovalWindow(win: BrowserWindow): boolean {
  return active?.win === win;
}
