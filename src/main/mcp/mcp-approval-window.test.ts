import Module from 'node:module';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { McpApprovalRequest } from '../../shared/mcp-types';

const require_ = createRequire(__filename);
type Listener = (...args: any[]) => void;

class FakeEmitter {
  private listeners = new Map<string, Array<{ fn: Listener; once: boolean }>>();

  on(event: string, fn: Listener): this {
    const entries = this.listeners.get(event) ?? [];
    entries.push({ fn, once: false });
    this.listeners.set(event, entries);
    return this;
  }

  once(event: string, fn: Listener): this {
    const entries = this.listeners.get(event) ?? [];
    entries.push({ fn, once: true });
    this.listeners.set(event, entries);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const entries = [...(this.listeners.get(event) ?? [])];
    for (const entry of entries) {
      if (entry.once) {
        const current = this.listeners.get(event) ?? [];
        this.listeners.set(
          event,
          current.filter((candidate) => candidate !== entry)
        );
      }
      entry.fn(...args);
    }
  }
}

class FakeWebContents extends FakeEmitter {
  sent: Array<{ channel: string; payload: unknown }> = [];
  windowOpenHandler: (() => { action: string }) | null = null;

  setWindowOpenHandler(handler: () => { action: string }): void {
    this.windowOpenHandler = handler;
  }

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }
}

class FakeBrowserWindow extends FakeEmitter {
  static instances: FakeBrowserWindow[] = [];
  readonly webContents = new FakeWebContents();
  readonly options: any;
  destroyed = false;
  shown = false;
  focused = false;
  url = '';
  flashFrames: boolean[] = [];

  constructor(options: any) {
    super();
    this.options = options;
    FakeBrowserWindow.instances.push(this);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }

  show(): void {
    this.shown = true;
  }

  focus(): void {
    this.focused = true;
    this.emit('focus');
  }

  isFocused(): boolean {
    return this.focused;
  }

  flashFrame(enabled: boolean): void {
    this.flashFrames.push(enabled);
  }

  loadURL(url: string): Promise<void> {
    this.url = url;
    return Promise.resolve();
  }
}

let locale = 'en-US';
const electronStub: any = {
  app: { getLocale: () => locale },
  BrowserWindow: FakeBrowserWindow,
};
const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

let mod: typeof import('./mcp-approval-window');

function request(reqId = 'req-1'): McpApprovalRequest {
  return {
    reqId,
    tool: 'whale_move_files',
    summary: '<img src=x onerror=alert(1)> Move one file',
    details: ['C:\\from\\<script>alert(1)</script>.txt', 'D:\\to\\file.txt'],
    expiresAt: Date.now() + 60_000,
  };
}

function onlyWindow(): FakeBrowserWindow {
  assert.equal(FakeBrowserWindow.instances.length, 1);
  return FakeBrowserWindow.instances[0];
}

beforeEach(() => {
  locale = 'en-US';
  FakeBrowserWindow.instances = [];
  delete require_.cache[require_.resolve('./mcp-approval-window')];
  mod = require_('./mcp-approval-window') as typeof mod;
});

afterEach(() => {
  for (const win of FakeBrowserWindow.instances) win.destroy();
  delete require_.cache[require_.resolve('./mcp-approval-window')];
});

describe('MCP desktop approval window', () => {
  it('opens an on-demand parentless sandboxed detail window, not a topmost one', () => {
    mod.presentMcpApproval(request(), () => undefined);
    const win = onlyWindow();

    assert.equal(win.options.parent, undefined);
    assert.equal(win.options.alwaysOnTop, false);
    assert.equal(win.options.skipTaskbar, false);
    assert.equal(win.options.minimizable, false);
    assert.equal(win.options.webPreferences.contextIsolation, true);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.options.webPreferences.sandbox, true);
    assert.equal(win.options.webPreferences.devTools, false);
    assert.match(
      win.options.webPreferences.preload as string,
      /mcp-approval-preload\.js$/
    );

    win.emit('ready-to-show');
    assert.equal(win.shown, true);
    assert.equal(win.focused, true);
    assert.equal(mod.isMcpApprovalWindow(win as never), true);
  });

  it('sends untrusted arguments over IPC instead of interpolating HTML', () => {
    const req = request();
    mod.presentMcpApproval(req, () => undefined);
    const win = onlyWindow();
    win.webContents.emit('did-finish-load');

    assert.deepEqual(win.webContents.sent, [
      { channel: 'mcp:approvalWindowRequest', payload: { request: req, labels: {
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
      } } },
    ]);
    const html = Buffer.from(win.url.split(',')[1], 'base64').toString('utf8');
    assert.equal(html.includes(req.summary), false);
    assert.equal(html.includes(req.details[0]), false);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /item\.textContent = detail/);
    assert.match(html, /<button id="deny" type="button" autofocus>/);
  });

  it('uses the matching localized desktop chrome', () => {
    locale = 'zh-CN';
    mod.presentMcpApproval(request(), () => undefined);
    const win = onlyWindow();
    win.webContents.emit('did-finish-load');
    const payload = win.webContents.sent[0].payload as {
      labels: { title: string; deny: string; allow: string };
    };
    assert.equal(payload.labels.title, 'WhaleTag — MCP 审批');
    assert.equal(payload.labels.deny, '拒绝');
    assert.equal(payload.labels.allow, '仅允许此次');
  });

  it('treats the native close button as exactly one denial', () => {
    const closed: string[] = [];
    mod.presentMcpApproval(request(), (reqId) => closed.push(reqId));
    const win = onlyWindow();

    win.emit('closed');
    win.emit('closed');
    assert.deepEqual(closed, ['req-1']);
    assert.equal(mod.isMcpApprovalWindow(win as never), false);
  });

  it('dismiss destroys the window without emitting a second denial', () => {
    const closed: string[] = [];
    mod.presentMcpApproval(request(), (reqId) => closed.push(reqId));
    const win = onlyWindow();

    mod.dismissMcpApproval('req-1');
    assert.equal(win.destroyed, true);
    assert.deepEqual(closed, []);
    assert.equal(mod.isMcpApprovalWindow(win as never), false);
  });

  it('fails closed and destroys the window when its content cannot load', () => {
    const closed: string[] = [];
    mod.presentMcpApproval(request(), (reqId) => closed.push(reqId));
    const win = onlyWindow();

    win.webContents.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', '', true);
    assert.deepEqual(closed, ['req-1']);
    assert.equal(win.destroyed, true);
  });

  for (const eventName of ['preload-error', 'render-process-gone']) {
    it(`fails closed immediately on ${eventName}`, () => {
      const closed: string[] = [];
      mod.presentMcpApproval(request(), (reqId) => closed.push(reqId));
      const win = onlyWindow();

      win.webContents.emit(eventName);
      assert.deepEqual(closed, ['req-1']);
      assert.equal(win.destroyed, true);
    });
  }

  it('ignores an aborted navigation because will-navigate already denies it', () => {
    const closed: string[] = [];
    mod.presentMcpApproval(request(), (reqId) => closed.push(reqId));
    const win = onlyWindow();

    win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', '', true);
    assert.deepEqual(closed, []);
    assert.equal(win.destroyed, false);
  });

  it('denies navigation and external window creation', () => {
    mod.presentMcpApproval(request(), () => undefined);
    const win = onlyWindow();
    assert.deepEqual(win.webContents.windowOpenHandler?.(), { action: 'deny' });
    let prevented = false;
    win.webContents.emit('will-navigate', {
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
  });
});
