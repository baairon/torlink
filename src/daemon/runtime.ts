// Headless runtime: drive the download queue without the Ink TUI.
//
// The TUI is one front-end over DownloadQueue; a seedbox needs another that has
// no terminal at all. This mirrors App.tsx's boot sequence (load config, restore
// queue/history/seeds) so a headless run resumes exactly what an interactive one
// would, then exposes a single addInput() the watch folder and HTTP API share.

import { promises as fs } from "node:fs";
import { loadConfig } from "../config/config";
import { applyIndexers } from "../config/indexers";
import { DownloadQueue } from "../download/queue";
import { keepTorrent, loadQueue, loadSeeds } from "../download/persist";
import { loadHistory } from "../download/history";
import { reconcileQueue } from "../download/reconcile";
import {
  BOOT_SETTLE_MS,
  armBootMarker,
  disarmBootMarker,
  wasBootInterrupted,
} from "../download/bootguard";
import { parseInput, type ParsedMagnet } from "../sources/magnet";
import {
  magnetFromTorrentBytes,
  magnetFromTorrentFile,
  readTorrentLink,
} from "../sources/torrentFile";

export interface Runtime {
  queue: DownloadQueue;
  downloadDir: string;
  // True when the previous run died mid-restore and this boot came up in safe
  // mode: everything paused, no engines started (see download/bootguard.ts).
  recovered?: boolean;
}

// Build a queue and restore persisted state, matching the TUI's boot order
// (history before seeds — seeds resolve against history). `downloadDir` falls
// back to the saved config's dir when the caller doesn't override it.
export async function startRuntime(overrideDir?: string, options: { playlist?: boolean } = {}): Promise<Runtime> {
  const cfg = await loadConfig();
  // A link added here can lead to an indexer on this machine. Reading the list
  // is what keeps one reachable under a bound interface (allowLocal in bind.ts).
  await applyIndexers();
  const queue = new DownloadQueue({ playlist: options.playlist });
  queue.setTrackers(cfg.trackers);
  // Crash-boot breaker, mirroring the TUI: a marker left by the previous run
  // means it died mid-restore, so restore paused with the engine cold.
  const safe = wasBootInterrupted();
  armBootMarker();
  queue.restore(reconcileQueue(await loadQueue()), { safe });
  queue.restoreHistory(await loadHistory());
  queue.restoreSeeds(await loadSeeds(), { safe });
  setTimeout(disarmBootMarker, BOOT_SETTLE_MS).unref();
  if (safe) {
    console.error("[torlnk] recovered from a crashed start: restored downloads are paused");
  }
  const downloadDir = overrideDir && overrideDir.trim() ? overrideDir.trim() : cfg.downloadDir;
  return { queue, downloadDir, recovered: safe };
}

export type AddOutcome = "added" | "duplicate" | "invalid";

// Turn a magnet URI, bare info hash, or a path to a .torrent file into a queued
// download. Deduplicates by info hash (the queue's own id), so re-submitting the
// same torrent is a no-op rather than a restart. Never throws — bad input is
// reported as "invalid" so callers (a watcher, an HTTP handler) can fail soft.
//
// Two more inputs are taken. An http(s) address is a link to a .torrent, the
// `link` a search row carries when its source gives no magnet: it is followed
// here (readTorrentLink) and answers with the file or passes on to a magnet.
// And the bytes of a .torrent already in hand, which is how an upload arrives.
// Whenever a .torrent was read, it is kept, so the download starts from the
// file itself (keepTorrent).
export interface AddInputOptions {
  // Treat an input ending in .torrent as a local file path and read it. Only
  // the watch folder opts in; a network caller (the HTTP add API) must never
  // be able to point the daemon at the local filesystem.
  allowTorrentPath?: boolean;
  // Per-torrent seed limit (ms after completion; 0 = never stop). Unset
  // inherits the daemon-wide --seed-time.
  seedTimeMs?: number;
  // The info hash the caller says a link leads to. A link that answers with
  // some other torrent is refused, as in the TUI (ui/links.ts).
  expect?: string;
}

export async function addInput(
  runtime: Runtime,
  input: string | Uint8Array,
  options: AddInputOptions = {},
): Promise<AddOutcome> {
  let parsed: ParsedMagnet | null;
  if (typeof input !== "string") {
    parsed = await magnetFromTorrentBytes(input);
  } else {
    const trimmed = input.trim();
    // Tested before the path below: a link can end in .torrent too.
    if (/^https?:\/\//i.test(trimmed)) {
      parsed = await readTorrentLink(trimmed).catch(() => null);
      if (parsed && options.expect !== undefined && parsed.infoHash !== options.expect) parsed = null;
    } else if (/\.torrent$/i.test(trimmed)) {
      if (!options.allowTorrentPath) return "invalid";
      parsed = await magnetFromTorrentFile(trimmed);
    } else {
      parsed = parseInput(trimmed);
    }
  }
  if (!parsed) return "invalid";
  if (runtime.queue.has(parsed.infoHash)) return "duplicate";
  await fs.mkdir(runtime.downloadDir, { recursive: true }).catch(() => {});
  runtime.queue.add(
    {
      ...(await keepTorrent(parsed)),
      ...(options.seedTimeMs !== undefined ? { seedTimeMs: options.seedTimeMs } : {}),
    },
    runtime.downloadDir,
  );
  return "added";
}
