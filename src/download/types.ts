import type { SourceId } from "../sources/types";

// "queued" = waiting for a free download slot (see TORLINK_MAX_DOWNLOADS). Unlike
// "paused" (an explicit user action) a queued item is started automatically as
// soon as a slot frees.
export type DownloadStatus = "downloading" | "queued" | "paused" | "completed" | "failed";

export type SeedStatus = "seeding" | "paused" | "missing";

export interface SeedItem {
  id: string;
  name: string;
  source?: SourceId;
  magnet: string;
  dir: string;
  sizeBytes: number;
  status: SeedStatus;
  uploadSpeed: number;
  uploaded: number;
  peers: number;
  // See QueueItem.trackerError.
  trackerError?: string;
}

export interface QueueItem {
  id: string;
  name: string;
  source?: SourceId;
  magnet: string;
  dir: string;
  status: DownloadStatus;
  progress: number;
  totalBytes: number;
  downloadedBytes: number;
  speed: number;
  peers: number;
  eta?: number;
  // How many files the torrent holds. Set by its own metadata and by nothing
  // else, so its presence is how the API tells that the metadata is in.
  files?: number;
  error?: string;
  addedAt: number;
  // Carried from add() into the history entry on completion (see HistoryItem).
  seedTimeMs?: number;
  // The torrent is private (BEP 27): announced to its own trackers only, with
  // no DHT and no peer exchange. Known from its .torrent file when it was added
  // from one, else from its metadata once that arrives. Carried into history,
  // so it holds while seeding too.
  private?: boolean;
  // What its tracker said when it last turned an announce down, gone once one
  // is accepted. Private torrents only, and never carried across a start.
  trackerError?: string;
}
