export interface CollectionTagChange {
  add: string[];
  remove: string[];
}

export interface CollectionTagReport {
  saved: number;
  failures: { filePath: string; error: string }[];
  indexErrors: { filePath: string; error: string }[];
  /** No definitive per-file acknowledgement. Never submit these again on retry. */
  uncertain: string[];
}
