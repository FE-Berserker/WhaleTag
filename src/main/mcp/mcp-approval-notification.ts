import {
  app,
  Notification,
  type NotificationConstructorOptions,
} from 'electron';
import type { McpApprovalRequest } from '../../shared/mcp-types';
import {
  dismissMcpApproval,
  labelsForLocale,
  presentMcpApproval,
} from './mcp-approval-window';

const WINDOWS_APP_ID = 'org.whaletag.app';
/** The one approval whose toast must not carry an Allow button (see below). */
const QUICK_ALLOW_EXCLUDED_TOOL = 'whale_add_location';
let appUserModelIdConfigured = false;

export type McpApprovalAnswer = (reqId: string, allowed?: boolean) => void;

interface ActiveApprovalNotification {
  request: McpApprovalRequest;
  notification: Notification;
  onAnswer: McpApprovalAnswer;
  dismissed: boolean;
  detailOpen: boolean;
}

let active: ActiveApprovalNotification | null = null;

export function isMcpApprovalNotificationSupported(): boolean {
  try {
    return Notification.isSupported();
  } catch {
    return false;
  }
}

function configureWindowsNotifications(): void {
  if (process.platform !== 'win32' || appUserModelIdConfigured) return;
  // Packaged NSIS installs this id with the Start Menu shortcut. Development
  // uses the pinned Electron executable id, matching Electron's toast docs.
  app.setAppUserModelId(app.isPackaged ? WINDOWS_APP_ID : process.execPath);
  appUserModelIdConfigured = true;
}

function closeDetailsOnAnswer(record: ActiveApprovalNotification): void {
  record.onAnswer(record.request.reqId, false);
}

function openDetails(record: ActiveApprovalNotification): void {
  if (record.dismissed || active !== record || record.detailOpen) return;
  record.detailOpen = true;
  try {
    presentMcpApproval(record.request, () => closeDetailsOnAnswer(record));
  } catch (error) {
    console.error('[mcp] approval details could not open:', error);
    record.onAnswer(record.request.reqId, false);
  }
}

function answer(
  record: ActiveApprovalNotification,
  allowed: boolean
): void {
  if (record.dismissed || active !== record) return;
  record.onAnswer(record.request.reqId, allowed);
}

/**
 * Present the actual Windows Action Center / macOS Notification Center toast.
 * No BrowserWindow is opened until the user selects the notification body.
 * Deny is action 0; Allow is action 1. The 60-second queue timer remains the
 * authority because a toast timing out can still be actionable in Action
 * Center. A manual dismissal denies; a system timeout does not settle early.
 *
 * `whale_add_location` gets no buttons: it widens what every external MCP
 * client can read from then on, and the toast shows no path (see the body
 * below) — so the only way to allow it is the detail window, which does.
 */
export function presentMcpApprovalNotification(
  request: McpApprovalRequest,
  onAnswer: McpApprovalAnswer
): void {
  if (active) throw new Error('another MCP system notification is active');
  if (!isMcpApprovalNotificationSupported()) {
    throw new Error('desktop notifications are not supported');
  }
  configureWindowsNotifications();
  const labels = labelsForLocale(app.getLocale());
  const quickButtons = request.tool !== QUICK_ALLOW_EXCLUDED_TOOL;
  const options: NotificationConstructorOptions = {
    title: labels.title,
    // Full paths stay behind the body-click detail window. Windows may show
    // toast text on the lock screen and retain it in Action Center history.
    body: [`${request.tool}: ${request.summary}`, labels.notificationHint].join(
      '\n'
    ),
    timeoutType: 'never',
    silent: false,
  };
  if (quickButtons && (process.platform === 'win32' || process.platform === 'darwin')) {
    options.actions = [
      { type: 'button', text: labels.deny },
      { type: 'button', text: labels.allow },
    ];
  }
  const notification = new Notification(options);
  const record: ActiveApprovalNotification = {
    request,
    notification,
    onAnswer,
    dismissed: false,
    detailOpen: false,
  };
  active = record;

  notification.on('click', () => openDetails(record));
  notification.on('action', (details) => {
    // Unknown action indices fail closed. Only the explicit second button can
    // authorize a write; there is no notification-body-click shortcut for it.
    // A tool without buttons has no Allow at all, whatever index arrives.
    answer(record, quickButtons && details.actionIndex === 1);
  });
  notification.on('close', (details) => {
    if (details.reason === 'userCanceled') answer(record, false);
  });
  notification.once('failed', () => answer(record, false));
  try {
    notification.show();
  } catch (error) {
    console.error('[mcp] system notification could not be shown:', error);
    answer(record, false);
  }
}

/** Remove the toast and any full-path detail window after either UI answers. */
export function dismissMcpApprovalNotification(reqId: string): void {
  if (!active || active.request.reqId !== reqId) {
    dismissMcpApproval(reqId);
    return;
  }
  const record = active;
  active = null;
  record.dismissed = true;
  try {
    record.notification.close();
  } catch (error) {
    console.error('[mcp] system notification dismissal failed:', error);
  } finally {
    dismissMcpApproval(reqId);
  }
}
