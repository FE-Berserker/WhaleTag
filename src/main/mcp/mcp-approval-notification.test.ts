import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import type {
  McpApprovalDesktopLabels,
  McpApprovalRequest,
} from '../../shared/mcp-types';

type Listener = (...args: any[]) => void;

class FakeNotification {
  static supported = true;
  static showError: Error | null = null;
  static instances: FakeNotification[] = [];
  readonly options: any;
  readonly listeners = new Map<string, Listener[]>();
  shown = false;
  closed = false;

  constructor(options: any) {
    this.options = options;
    FakeNotification.instances.push(this);
  }

  static isSupported(): boolean {
    return FakeNotification.supported;
  }

  on(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  once(event: string, listener: Listener): this {
    return this.on(event, listener);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }

  show(): void {
    if (FakeNotification.showError) throw FakeNotification.showError;
    this.shown = true;
  }

  close(): void {
    this.closed = true;
    this.emit('close', { reason: 'applicationHidden' });
  }
}

const labels: McpApprovalDesktopLabels = {
  title: 'WhaleTag — MCP 审批',
  heading: 'WhaleTag MCP 审批',
  intro: '核对完整路径',
  notificationHint: '点击通知查看完整路径',
  toolLabel: '工具',
  expiresIn: '剩余 {{seconds}} 秒',
  expired: '已超时',
  failed: '提交失败：{{message}}',
  deny: '拒绝',
  allow: '允许',
};

const appIds: string[] = [];
const electronStub = {
  app: {
    isPackaged: true,
    getLocale: () => 'zh-CN',
    setAppUserModelId: (id: string) => appIds.push(id),
  },
  Notification: FakeNotification,
};

const detailDismissals: string[] = [];
const detailPresentations: Array<{
  request: McpApprovalRequest;
  onClosed: (reqId: string) => void;
}> = [];
const windowStub = {
  labelsForLocale: () => labels,
  presentMcpApproval: (
    request: McpApprovalRequest,
    onClosed: (reqId: string) => void
  ) => {
    detailPresentations.push({ request, onClosed });
  },
  dismissMcpApproval: (reqId: string) => detailDismissals.push(reqId),
};

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  if (request === './mcp-approval-window') return windowStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

type NotificationModule = typeof import('./mcp-approval-notification');
let mod: NotificationModule;
let activeReqId: string | null = null;

before(async () => {
  mod = await import('./mcp-approval-notification');
});

afterEach(() => {
  if (activeReqId) mod.dismissMcpApprovalNotification(activeReqId);
  activeReqId = null;
  FakeNotification.supported = true;
  FakeNotification.showError = null;
  FakeNotification.instances = [];
  appIds.length = 0;
  detailDismissals.length = 0;
  detailPresentations.length = 0;
});

function request(overrides: Partial<McpApprovalRequest> = {}): McpApprovalRequest {
  return {
    reqId: 'notify-1',
    tool: 'whale_move_files',
    summary: 'Move files',
    details: ['C:\\root\\one.txt', 'D:\\root\\one.txt', 'C:\\root\\two.txt'],
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

function present(req = request()): Array<[string, boolean | undefined]> {
  const answers: Array<[string, boolean | undefined]> = [];
  activeReqId = req.reqId;
  mod.presentMcpApprovalNotification(req, (reqId, allowed) => {
    answers.push([reqId, allowed]);
    mod.dismissMcpApprovalNotification(reqId);
  });
  return answers;
}

describe('MCP native approval notification', () => {
  it('shows a toast with Deny/Allow and keeps full paths out of OS history', () => {
    const req = request();
    present(req);
    const toast = FakeNotification.instances[0];
    assert.equal(toast.shown, true);
    assert.equal(toast.options.timeoutType, 'never');
    assert.equal(toast.options.title, 'WhaleTag — MCP 审批');
    assert.deepEqual(toast.options.actions, [
      { type: 'button', text: '拒绝' },
      { type: 'button', text: '允许' },
    ]);
    assert.match(toast.options.body, /Move files/);
    assert.doesNotMatch(toast.options.body, /one\.txt/);
    assert.doesNotMatch(toast.options.body, /two\.txt/);
    // Do not use the 36-character request UUID as the Windows toast Tag,
    // whose platform limit is 16 characters.
    assert.equal(toast.options.id, undefined);
    assert.equal(appIds[0], 'org.whaletag.app');
    assert.equal(detailPresentations.length, 0);
  });

  it('settles Allow only from the explicit second action and closes the toast', () => {
    const answers = present();
    const toast = FakeNotification.instances[0];
    toast.emit('action', { actionIndex: 1 });
    assert.deepEqual(answers, [['notify-1', true]]);
    assert.equal(toast.closed, true);
    assert.deepEqual(detailDismissals, ['notify-1']);
  });

  it('fails closed for Deny and unknown action indices', () => {
    const denied = present(request({ reqId: 'deny' }));
    FakeNotification.instances[0].emit('action', { actionIndex: 0 });
    assert.deepEqual(denied, [['deny', false]]);

    const unknown = present(request({ reqId: 'unknown' }));
    FakeNotification.instances[1].emit('action', { actionIndex: 99 });
    assert.deepEqual(unknown, [['unknown', false]]);
  });

  it('gives whale_add_location no buttons: a toast without the path cannot allow it', () => {
    // Adding a location widens what every external MCP client can read from
    // then on, and the path is deliberately not in the toast. One tap on
    // "Allow" used to approve a directory the user had never been shown.
    const answers = present(
      request({
        reqId: 'add',
        tool: 'whale_add_location',
        summary: 'Add a new WhaleTag location with the path and access shown below?',
        details: ['Name: Docs', 'Path: C:\\private\\docs', 'Access: read and write'],
      })
    );
    const toast = FakeNotification.instances[0];
    assert.equal(toast.options.actions, undefined, 'no Deny/Allow buttons');
    // Were a platform to report an action all the same, index 1 is no Allow.
    toast.emit('action', { actionIndex: 1 });
    assert.deepEqual(answers, [['add', false]]);
    assert.equal(detailPresentations.length, 0);
  });

  it('opens the details of whale_add_location on body click — the one way to allow it', () => {
    present(
      request({
        reqId: 'add',
        tool: 'whale_add_location',
        summary: 'Add a new WhaleTag location with the path and access shown below?',
        details: ['Name: Docs', 'Path: C:\\private\\docs', 'Access: read and write'],
      })
    );
    FakeNotification.instances[0].emit('click');
    assert.equal(detailPresentations.length, 1);
    assert.equal(detailPresentations[0].request.tool, 'whale_add_location');
    assert.deepEqual(detailPresentations[0].request.details, [
      'Name: Docs',
      'Path: C:\\private\\docs',
      'Access: read and write',
    ]);
  });

  it('opens full-path details only on body click and closing details denies', () => {
    const answers = present();
    const toast = FakeNotification.instances[0];
    toast.emit('click');
    toast.emit('click');
    assert.equal(detailPresentations.length, 1);
    assert.equal(answers.length, 0);
    detailPresentations[0].onClosed('ignored');
    assert.deepEqual(answers, [['notify-1', false]]);
    assert.equal(toast.closed, true);
  });

  it('keeps an Action Center toast actionable after a system timeout', () => {
    const answers = present();
    const toast = FakeNotification.instances[0];
    toast.emit('close', { reason: 'timedOut' });
    assert.equal(answers.length, 0);
    toast.emit('action', { actionIndex: 1 });
    assert.deepEqual(answers, [['notify-1', true]]);
  });

  it('treats manual notification dismissal and delivery failure as denial', () => {
    const canceled = present(request({ reqId: 'canceled' }));
    FakeNotification.instances[0].emit('close', { reason: 'userCanceled' });
    assert.deepEqual(canceled, [['canceled', false]]);

    const failed = present(request({ reqId: 'failed' }));
    FakeNotification.instances[1].emit('failed');
    assert.deepEqual(failed, [['failed', false]]);
  });

  it('ignores late actions after dismissal', () => {
    const answers = present();
    const toast = FakeNotification.instances[0];
    mod.dismissMcpApprovalNotification('notify-1');
    activeReqId = null;
    toast.emit('action', { actionIndex: 1 });
    assert.deepEqual(answers, []);
  });

  it('fails closed when show throws and reports unsupported notifications', () => {
    FakeNotification.showError = new Error('toast unavailable');
    const answers = present(request({ reqId: 'show-error' }));
    assert.deepEqual(answers, [['show-error', false]]);

    FakeNotification.supported = false;
    assert.equal(mod.isMcpApprovalNotificationSupported(), false);
    assert.throws(
      () => mod.presentMcpApprovalNotification(request(), () => undefined),
      /not supported/
    );
  });
});
