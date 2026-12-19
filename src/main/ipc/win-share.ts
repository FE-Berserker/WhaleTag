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
} from '../win-share/share';

/**
 * `share:*` — Windows folder sharing (docs/22). Status is a read-only
 * snapshot; apply validates the untrusted payload itself (not the renderer's
 * types) and raises a single UAC prompt. The board and network channels take
 * a path, a host name or credentials from the renderer and validate them the
 * same way; no password is kept on this side of the bridge. The message
 * channels take one untrusted request each and validate it whole.
 */
export function registerWinShareHandlers(): void {
  typedHandle('share:getStatus', () => getWinShareStatus());
  typedHandle('share:apply', (_event, req) => applyWinShare(req));
  typedHandle('share:describeLocation', (_event, locationPath) =>
    describeShareLocation(locationPath)
  );
  typedHandle('share:getBoard', (_event, locationPath) => getShareBoard(locationPath));
  typedHandle('share:discoverHosts', () => discoverSmbHosts());
  typedHandle('share:listRemoteShares', (_event, host) => listRemoteShares(host));
  typedHandle('share:connectShare', (_event, req) => connectShare(req));
  typedHandle('share:getMessages', (_event, req) => getShareMessages(req));
  typedHandle('share:postMessage', (_event, req) => postShareMessage(req));
  typedHandle('share:readMessages', (_event, req) => readShareMessages(req));
  typedHandle('share:deleteMessage', (_event, req) => deleteShareMessage(req));
  typedHandle('share:setMessageIdentity', (_event, req) => setShareMessageIdentity(req));
}
