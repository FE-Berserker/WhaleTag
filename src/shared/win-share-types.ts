/**
 * Contracts for Windows folder sharing (docs/22): WhaleTag drives the SMB
 * shares Windows itself manages — any number of folders, each with a share
 * name and a list of who may open it. The people who may be let in are the
 * computer's share users: local Windows accounts WhaleTag creates and
 * manages, one list for the whole computer (an account name is unique on
 * it); which of them may open which folder is kept per shared folder. The
 * main process owns the intended state (`<userData>/win-share.json`, never a
 * password); the renderer submits changes through `share:apply`, which
 * raises a single UAC prompt.
 */

/** `read` opens files; `change` also creates, edits and deletes files. */
export type WinSharePermission = 'read' | 'change';

/** One of the computer's share users as persisted by main — the password is never stored. */
export interface WinSharePoolUser {
  name: string;
}

/** What a share user may do in one shared folder. */
export interface WinShareUser {
  name: string;
  permission: WinSharePermission;
}

/** One shared folder. */
export interface WinShareFolder {
  /** Absolute path of the folder to share. */
  folderPath: string;
  /** SMB share name (`\\COMPUTER\<shareName>`). */
  shareName: string;
  /** Share users who may open this folder, with their permission. */
  users: WinShareUser[];
}

/** Intended state, owned by the main process. */
export interface WinShareConfig {
  /** The computer's share users, in the order they were added. */
  users: WinSharePoolUser[];
  /** The shared folders, in the order they were added. */
  shares: WinShareFolder[];
  /**
   * Keep the computer from going to sleep on its own while WhaleTag runs,
   * so the other devices can reach the shares at any time (docs/22 §3.7).
   * Absent when off — the switch is only written while it is on.
   */
  keepAwake?: boolean;
}

/** A share user as submitted for apply; `password` is set when it must be created or changed. */
export interface WinShareApplyPoolUser extends WinSharePoolUser {
  password?: string;
}

/**
 * One `share:apply` submission. Settings sends the whole list of shared
 * folders, the whole list of share users, or both at once (one prompt);
 * the workbench of a shared folder sends who may open that one folder.
 * Main makes Windows match the whole intended state that follows from it.
 */
export type WinShareApplyRequest =
  | {
      kind: 'shares';
      /** The shared folders to keep; a folder already on the list keeps its users. */
      shares: { folderPath: string; shareName: string }[];
      /** The share users to keep as well, new ones with a password; those left out are removed. */
      users?: WinShareApplyPoolUser[];
    }
  | {
      kind: 'users';
      /** The share users to keep, new ones with a password; those left out are removed. */
      users: WinShareApplyPoolUser[];
    }
  | {
      kind: 'access';
      /** The shared folder, as it is on the list. */
      folderPath: string;
      /** The share users who may open it. */
      users: WinShareUser[];
    };

/** One entry of a share's permission list as Windows reports it. */
export interface WinShareAccessEntry {
  /** `DOMAIN\name` or a well-known SID such as `Everyone`. */
  account: string;
  right: 'Read' | 'Change' | 'Full';
}

/** What Windows currently has for one configured share. */
export interface WinShareActual {
  path: string;
  access: WinShareAccessEntry[];
}

export interface WinShareAccountState {
  name: string;
  exists: boolean;
  enabled: boolean;
  /**
   * WhaleTag created the account (its description carries the marker the
   * apply script sets); only such an account's password is ever changed.
   */
  managed: boolean;
}

/** Snapshot returned by both `share:*` channels. */
export interface WinShareStatus {
  /** `process.platform` of the main process. */
  platform: string;
  /** Folder sharing is only available on Windows. */
  supported: boolean;
  /** NetBIOS computer name for the `\\COMPUTER\share` address; null when unknown. */
  computerName: string | null;
  /** Intended state (persisted). */
  config: WinShareConfig;
  /** What Windows has for each shared folder, in the order of `config.shares`; null when the share does not exist. */
  actual: (WinShareActual | null)[];
  /** Existence of each share user's account according to Windows, in the order of `config.users`. */
  accounts: WinShareAccountState[];
  /** Set when Windows could not be queried; the rest of the snapshot is still filled. */
  error: string | null;
}

/** Outcome of `share:apply`; `cancelled` means the UAC prompt was declined and nothing changed. */
export interface WinShareApplyResult {
  cancelled: boolean;
  status: WinShareStatus;
  /**
   * Set when Windows took the changes but something around them did not
   * work — a description file other WhaleTag users rely on
    * (`<folder>/.whale/wss.json`) could not be written or removed, or an
   * account could not be deleted, or a folder that was only to lose its
   * grants is reached through a link now and was left as it is (docs/22
   * §5, `skipped`). The sharing itself works.
   */
  warning: string | null;
}

/**
 * What a sharing WhaleTag leaves in the shared folder (`<folder>/.whale/wss.json`)
 * so that a WhaleTag opening that folder over the network can recognise the
 * share and knows who may be addressed in its messages. The access users'
 * names travel in it; a password never does.
 */
export interface WinShareDescriptor {
  schema: 'whaletag-share/1';
  shareName: string;
  computerName: string;
  /** `\\COMPUTER\shareName`, as typed into Explorer's address bar. */
  address: string;
  /** Windows account that shared the folder. */
  owner: string;
  /** Names of the access users of the share (who can be @-addressed); absent in older files. */
  users: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * How a location relates to folder sharing: it is (or contains) a folder
 * this computer shares, or it is somebody else's share opened over the
 * network. On the sharing side `folderPath` is the shared folder the
 * location's messages belong to: the one around the location that lies
 * closest to it, else the first one inside it.
 */
export type ShareLocationRole =
  | { kind: 'admin'; folderPath: string }
  | { kind: 'member'; descriptor: WinShareDescriptor };

/** One shared folder as the board of a location lists it. */
export interface ShareBoardShare {
  /** Its place in `status.config.shares` and `status.actual`. */
  index: number;
  folderPath: string;
  /** The shared folder inside the location; null when the location is the shared folder or lies in it. */
  relativePath: string | null;
  /** Null when the description file is missing (the board then says so). */
  descriptor: WinShareDescriptor | null;
}

/** Share board of the location that is (or contains) one or more of this computer's shared folders. */
export interface ShareBoardAdmin {
  role: 'admin';
  status: WinShareStatus;
  /**
   * Every shared folder that lies around the location or inside it, the
   * one first that the location's messages belong to; never empty.
   */
  shares: ShareBoardShare[];
}

/** Share board of a location that is somebody else's shared folder. */
export interface ShareBoardMember {
  role: 'member';
  descriptor: WinShareDescriptor;
  /** Whether this account may create files there; null when the folder could not be probed. */
  canWrite: boolean | null;
}

export type ShareBoard = ShareBoardAdmin | ShareBoardMember;

/** A computer in the local network that answers on the SMB port. */
export interface SmbHost {
  /** IPv4 address. */
  address: string;
  /** Host name when a reverse lookup found one. */
  name: string | null;
}

export interface RemoteShare {
  name: string;
  comment: string;
}

/** Disk shares of a remote computer, or why they could not be listed. */
export type RemoteShareList =
  | { ok: true; shares: RemoteShare[] }
  | {
      ok: false;
      code: number;
      needsCredentials: boolean;
      /** PowerShell's own diagnostic when no Windows network code was available. */
      message?: string;
    };

/** Open a session to a remote share; the password is used once and not stored by WhaleTag. */
export interface ShareConnectRequest {
  host: string;
  share: string;
  /** Empty for the credentials this Windows account is already using. */
  userName: string;
  password: string;
  /** Save the credentials in Windows Credential Manager so the share stays reachable. */
  remember: boolean;
  /**
   * When this computer already talks to that computer as somebody else
   * (Windows error 1219), drop those old sessions even if files on them are
   * open, then connect. Without it the old sessions are only dropped when idle.
   */
  force: boolean;
}

export type ShareConnectResult =
  | {
      ok: true;
      remembered: boolean;
      /**
       * Windows already keeps credentials for that computer under this
       * account; they were left as they are and nothing new was remembered.
       */
      credentialConflict?: string;
    }
  | {
      ok: false;
      code: number;
      /** A forced connect was not confirmed natively; nothing was changed. */
      cancelled?: true;
      /** PowerShell's own diagnostic when no Windows network code was available. */
      message?: string;
    };
