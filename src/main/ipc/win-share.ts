import { BrowserWindow, dialog } from 'electron';
import { typedHandle } from './typed';
import {
  deleteShareMessage,
  getShareMessages,
  postShareMessage,
  readShareMessages,
  setShareMessageIdentity,
} from '../win-share/messages';
import { connectShare, discoverSmbHosts, listRemoteShares } from '../win-share/network';
import {
  applyWinShare,
  describeShareLocation,
  getShareBoard,
  getWinShareStatus,
  setWinShareKeepAwake,
} from '../win-share/share';
import { flushKnownRootsWrites, rememberPickedRoot } from '../known-roots';
import { isValidHostName, isValidRemoteShareName, shareAddress } from '../../shared/win-share-rules';
import type { ShareConnectRequest } from '../../shared/win-share-types';

/** A real folder location, not the IPC$ share used only to list a server's shares. */
function connectableNetworkLocation(req: ShareConnectRequest): string | null {
  if (!req || typeof req !== 'object') return null;
  const { host, share } = req;
  if (
    typeof host !== 'string' || !isValidHostName(host) ||
    typeof share !== 'string' || !isValidRemoteShareName(share) ||
    share.toLowerCase() === 'ipc$'
  ) return null;
  return shareAddress(host, share);
}

/**
 * The location allow-list needs main-process proof of a user choice. The Add
 * Network Location form is not that proof: a compromised renderer could call
 * connectShare itself and otherwise expose any readable share. Approve the
 * exact UNC address natively before opening the SMB connection, then remember
 * that same address only after Windows accepts the credentials.
 */
async function confirmNetworkLocation(
  address: string,
  win: BrowserWindow | null
): Promise<boolean> {
  const options = {
    type: 'question' as const,
    buttons: ['Add location', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Add network location?',
    message: `Add ${address} as a location?`,
    detail: 'WhaleTag will be able to read and manage files in this shared folder.',
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

/**
 * Native prompt before the connections this computer holds to `req.host` as
 * another account are dropped (Windows error 1219, docs/22 §3.5). The
 * renderer only asks for a forced connect; this side decides.
 * Cancel/Escape → false.
 */
export async function confirmForceConnect(
  req: ShareConnectRequest,
  win: BrowserWindow | null
): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    buttons: ['Close them and connect', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Close the other connections?',
    message: `This computer already connects to \\${req.host} as another account.`,
    detail:
      'Windows allows one account per computer, so those connections are ' +
      'closed first — even where files from that computer are open — before ' +
      `\\\\${req.host}\\${req.share} is opened. Save your work on files from ` +
      'that computer first.',
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

/**
 * `share:*` — Windows folder sharing (docs/22). Status is a read-only
 * snapshot; apply validates the untrusted payload itself (not the renderer's
 * types) and raises a single UAC prompt. The board and network channels take
 * a path, a host name or credentials from the renderer and validate them the
 * same way; no password is kept on this side of the bridge. The keep-awake
 * switch (docs/22 §3.7) takes one boolean, validated in main like the rest.
 * The message channels take one untrusted request each and validate it whole.
 */
export function registerWinShareHandlers(): void {
  typedHandle('share:getStatus', () => getWinShareStatus());
  typedHandle('share:apply', (_event, req) => applyWinShare(req));
  typedHandle('share:setKeepAwake', (_event, enabled) => setWinShareKeepAwake(enabled));
  typedHandle('share:describeLocation', (_event, locationPath) =>
    describeShareLocation(locationPath)
  );
  typedHandle('share:getBoard', (_event, locationPath) => getShareBoard(locationPath));
  typedHandle('share:discoverHosts', () => discoverSmbHosts());
  typedHandle('share:listRemoteShares', (_event, host) => listRemoteShares(host));
  typedHandle('share:connectShare', async (event, req) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const location = connectableNetworkLocation(req);
    if (location && !await confirmNetworkLocation(location, win)) {
      return { ok: false as const, code: 0, cancelled: true as const };
    }
    const result = await connectShare(req, (r) => confirmForceConnect(r, win));
    if (location && result.ok) {
      rememberPickedRoot(location);
      await flushKnownRootsWrites();
    }
    return result;
  });
  typedHandle('share:getMessages', (_event, req) => getShareMessages(req));
  typedHandle('share:postMessage', (_event, req) => postShareMessage(req));
  typedHandle('share:readMessages', (_event, req) => readShareMessages(req));
  typedHandle('share:deleteMessage', (_event, req) => deleteShareMessage(req));
  typedHandle('share:setMessageIdentity', (_event, req) => setShareMessageIdentity(req));
}
