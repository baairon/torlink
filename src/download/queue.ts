import { EventEmitter } from "node:events";
import { TorrentEngine, message, type AddHandlers, type NetworkPatch, type ReconfigureResult } from "./engine";
import type { NetworkStatus } from "./network";
import {
  saveQueue,
  saveQueueSync,
  saveSeeds,
  saveSeedsSync,
  saveTorrentMeta,
  torrentMetaPath,
  torrentMetaExists,
  exportTorrentMeta,
  deleteTorrentMeta,
  type SeedRecord,
} from "./persist";
import { saveHistory, saveHistorySync, type HistoryItem } from "./history";
import { deleteSeedData } from "./delete-data";
import { writePlaylists } from "./playlist";
import { disarmBootMarker } from "./bootguard";
import { trackersOf } from "../sources/magnet";
import type { QueueItem, SeedItem } from "./types";
import type { SourceId } from "../sources/types";

/**
 * A real seed never pulls data off the network: verifying on-disk files reads
 * the disk (network speed stays 0), only fetching *missing* data raises it. So
 * sustained network download on a "seed" means its files are gone or partial.
 * Size-agnostic (a 50 GB verify never trips it) and cross-platform (webtorrent
 * owns the real on-disk paths, so we never guess sanitized filenames).
 */
export function strayDownload(s: { total: number; progress: number; speed: number }): boolean {
  return s.total > 0 && s.progress < 1 && s.speed > 0;
}

const STRAY_TICKS = 2; // consecutive stray polls before flagging missing (~1s)

// How long (ms) the stray-download detector keeps ignoring a restored seed once
// webtorrent has checked its on-disk pieces. Nothing is downloaded during the
// check, but the moment it ends any piece that failed it is fetched from peers,
// which reads the same as a missing file. The check grows with the torrent: on
// a 24 GB seed a window counted from add time ran out long before the check
// did, and the repair that followed got a seed with its data on disk flagged
// missing. So the clock starts when the check ends (the engine's onReady), and
// the grace only has to cover that repair.
const SEED_GRACE_MS = 10_000;

// A magnet with no peers never fires onMetadata or onError, so a metadata-only
// fetch (fetchAndExportTorrent) would otherwise hang forever. Give up after
// this long and fall into the same "export failed" path as a real error.
const FETCH_METADATA_TIMEOUT_MS = 20_000;

const POLL_MS = 500;
const HISTORY_MAX = 500;

// Max torrents allowed to actively download at once. Overflow waits as "queued"
// and starts automatically when a slot frees. 0 / unset = unlimited (default).
function readMaxDownloads(): number {
  const v = Number(process.env.TORLINK_MAX_DOWNLOADS);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export interface AddInput {
  id: string;
  name: string;
  magnet: string;
  source?: SourceId;
  sizeBytes?: number;
  // Stop seeding this long (ms) after it finishes; 0 = never. Undefined leaves
  // the daemon-wide --seed-time in charge.
  seedTimeMs?: number;
  // The .torrent this came from marks it private (see QueueItem.private).
  private?: boolean;
}

export interface RestoreOptions {
  // Safe mode: the previous boot died while restoring (see bootguard.ts), so
  // bring every item back paused and start no engines. The list stays intact
  // and visible; the user resumes each item on their own terms.
  safe?: boolean;
}

export class DownloadQueue extends EventEmitter {
  private items = new Map<string, QueueItem>();
  private engine: TorrentEngine;
  private poll: ReturnType<typeof setInterval> | null = null;
  private history: HistoryItem[] = [];
  private seeds = new Map<string, SeedItem>();
  private strayHits = new Map<string, number>();
  // When each seed's grace began; null while webtorrent is still checking a
  // restored seed's files on disk, before the clock has started.
  private seedStartedAt = new Map<string, number | null>();
  private trackers: string[] = [];

  // Max torrents allowed to download at once; overflow waits as "queued".
  private readonly maxDownloads: number;
  // Write playlist.m3u into a finished download's media folders.
  private readonly playlist: boolean;

  constructor(opts?: { maxDownloads?: number; playlist?: boolean }) {
    super();
    this.maxDownloads = opts?.maxDownloads ?? readMaxDownloads();
    this.playlist = opts?.playlist ?? !process.env.TORLINK_NO_PLAYLIST;
    // Last, after every field above: a bound interface that is down at boot
    // reports so from inside this call, and that report touches the maps.
    this.engine = new TorrentEngine({ onNetwork: (status) => this.networkChanged(status) });
  }

  // The bound interface (see download/network.ts) came or went. Nothing about
  // an item changes: it stays "downloading" or "seeding" and the engine brings
  // it back by itself. Only the live numbers go, so a stalled row reads as
  // stalled, and a seed re-verifies on its return like a restored one does.
  private networkChanged(status: NetworkStatus): void {
    if (!status.online) {
      this.zeroLiveStats();
      for (const sd of this.seeds.values()) {
        if (sd.status === "seeding") this.seedStartedAt.set(sd.id, null);
      }
      this.changed();
    }
    this.emit("network", status);
  }

  networkStatus(): NetworkStatus {
    return this.engine.networkStatus();
  }

  reconfigureNetwork(patch: NetworkPatch): ReconfigureResult {
    return this.engine.reconfigure(patch);
  }

  private zeroLiveStats(): void {
    for (const it of this.items.values()) {
      if (it.status === "downloading") {
        it.speed = 0;
        it.peers = 0;
        it.eta = undefined;
      }
      it.trackerError = undefined;
    }
    for (const sd of this.seeds.values()) {
      if (sd.status === "seeding") {
        sd.uploadSpeed = 0;
        sd.peers = 0;
      }
      sd.trackerError = undefined;
    }
  }

  // Extra announce URLs appended to every torrent added from now on.
  // Existing running torrents aren't retro-updated — the change takes effect
  // for the next add / resume / re-seed.
  setTrackers(trackers: string[]): void {
    this.trackers = trackers;
  }

  getItems(): QueueItem[] {
    return [...this.items.values()].sort((a, b) => b.addedAt - a.addedAt);
  }

  get activeCount(): number {
    let n = 0;
    for (const it of this.items.values()) if (it.status === "downloading") n++;
    return n;
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  add(input: AddInput, dir: string): void {
    if (this.seeds.has(input.id)) {
      this.engine.remove(input.id);
      this.seeds.delete(input.id);
      this.strayHits.delete(input.id);
      this.seedStartedAt.delete(input.id);
      void this.persistSeeds();
    }
    const existing = this.items.get(input.id);
    if (existing && existing.status !== "failed") return;
    // A torrent that was private the last time it was here still is: a
    // re-download from history carries only the magnet.
    const isPrivate =
      input.private || existing?.private || this.history.find((h) => h.id === input.id)?.private;
    const item: QueueItem = existing
      ? {
          ...existing,
          // A re-add is a fresh request, so it targets the dir asked for now.
          // Partial data doesn't follow to a new folder, so resume progress
          // only survives when the dir is unchanged.
          dir,
          status: "downloading",
          error: undefined,
          speed: 0,
          ...(input.seedTimeMs !== undefined ? { seedTimeMs: input.seedTimeMs } : {}),
          ...(isPrivate ? { private: true } : {}),
          ...(existing.dir === dir
            ? {}
            : { progress: 0, downloadedBytes: 0, eta: undefined }),
        }
      : {
          id: input.id,
          name: input.name,
          source: input.source,
          magnet: input.magnet,
          dir,
          status: "downloading",
          progress: 0,
          totalBytes: input.sizeBytes ?? 0,
          downloadedBytes: 0,
          speed: 0,
          peers: 0,
          addedAt: Date.now(),
          ...(input.seedTimeMs !== undefined ? { seedTimeMs: input.seedTimeMs } : {}),
          ...(isPrivate ? { private: true } : {}),
        };
    // Respect the concurrent-download cap: start now if a slot is free, else
    // hold the torrent as "queued" until one frees (see promote()).
    const start = this.maxDownloads === 0 || this.activeCount < this.maxDownloads;
    item.status = start ? "downloading" : "queued";
    this.items.set(item.id, item);
    if (start) {
      this.startEngine(item);
      this.ensurePoll();
    }
    this.changed();
    void this.persist();
  }

  private startEngine(item: QueueItem): void {
    item.trackerError = undefined;
    try {
      // Prefer the stored .torrent over the magnet, exactly as startSeeding
      // does. A magnet carries no piece hashes, so the client cannot verify a
      // single byte until the swarm serves it metadata, which is merely slow
      // for a popular torrent and terminal for one that nobody else has yet.
      // With the metadata on disk it verifies the local files immediately, so
      // a re-add of something already downloaded, and a torrent created from
      // local content, both go straight to complete instead of waiting on
      // peers that may not exist. Resolved on every attach, so metadata that
      // lands later still wins when the engine re-attaches after a reconnect.
      const source = (): string =>
        torrentMetaExists(item.id) ? torrentMetaPath(item.id) : item.magnet;
      // The magnet's own trackers ride along regardless of which source won.
      // A row merged from several sources carries all of their announce URLs
      // (see mergeMagnetTrackers), and a stored .torrent only knows the list it
      // shipped with, so passing them explicitly is what keeps that merge from
      // being undone on resume. webtorrent dedupes announce internally.
      //
      // A private torrent gets none of that (BEP 27): it is announced to the
      // trackers its own file or magnet names and nowhere else, so neither the
      // trackers merged in from other sources nor the user's own are added.
      const announce = item.private ? [] : [...(trackersOf(item.magnet) ?? []), ...this.trackers];
      this.engine.add(item.id, source, item.dir, this.engineHandlers(item.id), announce, item.private);
    } catch (e) {
      // engine.add routes webtorrent's own synchronous failures through
      // onError, so the only throw that reaches here is the client failing to
      // construct at all (a broken native module, a hostile environment). Fail
      // this one item instead of the caller, which is usually a whole restore.
      item.status = "failed";
      item.error = message(e);
      item.speed = 0;
      item.peers = 0;
    }
  }

  /**
   * Start queued torrents (oldest first) while download slots are free. Called
   * whenever a slot opens up — a download finishes, fails, is paused, or is
   * cancelled. With no cap (maxDownloads 0) nothing queues in-session, but
   * persisted "queued" items from an earlier capped run must still start, so
   * 0 means no ceiling here rather than an early return.
   */
  private promote(): void {
    const cap = this.maxDownloads === 0 ? Infinity : this.maxDownloads;
    let started = false;
    while (this.activeCount < cap) {
      const next = [...this.items.values()]
        .filter((it) => it.status === "queued")
        .sort((a, b) => a.addedAt - b.addedAt)[0];
      if (!next) break;
      next.status = "downloading";
      next.speed = 0;
      this.startEngine(next);
      started = true;
    }
    if (started) {
      this.ensurePoll();
      this.changed();
      void this.persist();
    }
  }

  // One torrent serves an item across its whole life (download -> seed ->
  // missing), so the engine handlers are phase-aware: they look up the id in
  // `items` (still downloading) or `seeds` (finished, now seeding) and act on
  // whichever it currently is.
  private engineHandlers(id: string): AddHandlers {
    return {
      onMetadata: (meta) => {
        // Capture the .torrent metadata as soon as it arrives so a later re-seed
        // can verify the on-disk file locally (a bare magnet would have to
        // re-fetch this from the swarm, which fails for rare/dead torrents).
        const kept = meta.torrentFile ? saveTorrentMeta(id, meta.torrentFile) : Promise.resolve();
        if (meta.private) this.learnedPrivate(id, kept);
        const it = this.items.get(id);
        if (!it) return; // the rest only matters while still downloading
        if (meta.name) it.name = meta.name;
        if (meta.total) it.totalBytes = meta.total;
        it.files = meta.files;
        this.changed();
        void this.persist();
      },
      onReady: () => {
        // A restored seed's on-disk check just finished: start its grace clock.
        if (this.seedStartedAt.get(id) === null) this.seedStartedAt.set(id, Date.now());
      },
      onDone: () => {
        const it = this.items.get(id);
        if (it) {
          // Download finished: record it and keep the torrent seeding.
          if (it.totalBytes) it.downloadedBytes = it.totalBytes;
          this.complete(it);
          return;
        }
        // A re-seed (restart / manual resume) passed verification: the file is
        // confirmed on disk, so clear stray-detection state and end its grace.
        if (this.seeds.has(id)) {
          this.strayHits.set(id, 0);
          this.seedStartedAt.delete(id);
        }
      },
      onVerified: (times) => {
        // Kept with its history entry and handed back on its next start as a
        // seed (attachSeed), which skips the check while the times still hold.
        const h = this.history.find((entry) => entry.id === id);
        const kept = h?.mtimes;
        if (!h || (kept?.length === times.length && times.every((t, i) => t === kept[i]))) return;
        h.mtimes = times;
        void saveHistory(this.history).catch(() => {});
      },
      onTracker: (refusal) => {
        const row = this.items.get(id) ?? this.seeds.get(id);
        const said = refusal ?? undefined;
        if (!row || row.trackerError === said) return;
        row.trackerError = said;
        this.changed();
      },
      onError: (msg) => {
        const it = this.items.get(id);
        if (it) {
          it.status = "failed";
          it.error = msg;
          it.speed = 0;
          it.peers = 0;
          this.changed();
          void this.persist();
          this.promote(); // a slot just freed
          this.maybeStopPoll();
          return;
        }
        const sd = this.seeds.get(id);
        if (sd) {
          sd.status = "missing";
          sd.uploadSpeed = 0;
          sd.peers = 0;
          this.seedStartedAt.delete(id);
          this.changed();
          void this.persistSeeds();
          this.maybeStopPoll();
        }
      },
    };
  }

  private complete(it: QueueItem): void {
    this.recordHistory(it);
    this.items.delete(it.id);
    // Opt-out seeding: a finished download is already a complete, verified
    // torrent, so keep it alive and seeding instead of tearing it down.
    this.beginSeed(it);
    // Only here, never when a restored seed passes verification: that fires
    // on every launch, and would put back a playlist the user deleted.
    if (this.playlist) void writePlaylists(it.dir, this.engine.filePaths(it.id));
    this.emit("completed", it.name);
    this.changed();
    void this.persist();
    this.promote(); // a slot just freed
    this.maybeStopPoll();
  }

  // Adopt the just-finished download's live torrent as a seed in place: no
  // re-add, no re-verify (progress is already 1, so stray detection never
  // trips). Restart / manual resume go through startSeeding instead.
  private beginSeed(it: QueueItem): void {
    if (!it.magnet) return;
    this.seeds.set(it.id, {
      id: it.id,
      name: it.name,
      source: it.source,
      magnet: it.magnet,
      dir: it.dir,
      sizeBytes: it.totalBytes,
      status: "seeding",
      uploadSpeed: 0,
      uploaded: 0,
      peers: 0,
    });
    this.strayHits.set(it.id, 0);
    this.seedStartedAt.set(it.id, Date.now());
    this.ensurePoll();
    void this.persistSeeds();
  }

  private tick(): void {
    let any = false;
    for (const it of this.items.values()) {
      if (it.status !== "downloading") continue;
      const s = this.engine.stats(it.id);
      if (!s) continue;
      it.progress = Math.min(100, Math.round(s.progress * 100));
      it.downloadedBytes = s.downloaded;
      if (s.total) it.totalBytes = s.total;
      it.speed = s.speed;
      it.peers = s.peers;
      it.eta =
        s.timeRemaining > 0 && Number.isFinite(s.timeRemaining)
          ? s.timeRemaining / 1000
          : undefined;
      if (s.name) it.name = s.name;
      any = true;
    }
    const now = Date.now();
    for (const sd of this.seeds.values()) {
      if (sd.status !== "seeding") continue;
      const s = this.engine.stats(sd.id);
      if (!s) continue;
      // Safety-net: a seed that's pulling data has lost its files on disk. Give
      // it a couple of ticks (ignore a one-piece repair blip), then stop it and
      // flag missing, never re-download the whole thing.
      //
      // Skip seeds webtorrent is still checking (a null start) and seeds still
      // inside the grace after it: until then progress < 1 with downloadSpeed > 0
      // is perfectly normal.
      const started = this.seedStartedAt.get(sd.id);
      const age = started === null ? 0 : now - (started ?? 0);
      if (age > SEED_GRACE_MS && strayDownload(s)) {
        const hits = (this.strayHits.get(sd.id) ?? 0) + 1;
        this.strayHits.set(sd.id, hits);
        if (hits >= STRAY_TICKS) {
          this.engine.remove(sd.id);
          this.strayHits.delete(sd.id);
          this.seedStartedAt.delete(sd.id);
          sd.status = "missing";
          sd.uploadSpeed = 0;
          sd.peers = 0;
          void this.persistSeeds();
        }
        any = true;
        continue;
      }
      this.strayHits.set(sd.id, 0);
      sd.uploadSpeed = s.uploadSpeed;
      sd.uploaded = s.uploaded;
      sd.peers = s.peers;
      any = true;
    }
    if (any) this.changed();
  }

  private ensurePoll(): void {
    if (this.poll) return;
    this.poll = setInterval(() => this.tick(), POLL_MS);
    this.poll.unref();
  }

  private maybeStopPoll(): void {
    if (this.activeCount === 0 && this.seedingCount === 0 && this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
  }

  pause(id: string): void {
    const it = this.items.get(id);
    // A queued (not-yet-started) item can be paused too; only a downloading one
    // holds a live engine + frees a slot on pause.
    if (!it || (it.status !== "downloading" && it.status !== "queued")) return;
    const wasDownloading = it.status === "downloading";
    it.status = "paused";
    it.speed = 0;
    it.peers = 0;
    it.eta = undefined;
    it.trackerError = undefined;
    if (wasDownloading) this.engine.remove(id);
    this.changed();
    void this.persist();
    if (wasDownloading) {
      this.promote(); // a slot just freed
      this.maybeStopPoll();
    }
  }

  resume(id: string): void {
    const it = this.items.get(id);
    if (!it || it.status !== "paused") return;
    // Respect the cap on manual resume: start if a slot is free, else re-queue.
    const start = this.maxDownloads === 0 || this.activeCount < this.maxDownloads;
    it.status = start ? "downloading" : "queued";
    if (start) {
      this.startEngine(it);
      this.ensurePoll();
    }
    this.changed();
    void this.persist();
  }

  togglePause(id: string): void {
    const it = this.items.get(id);
    if (!it) return;
    if (it.status === "downloading" || it.status === "queued") this.pause(id);
    else if (it.status === "paused") this.resume(id);
  }

  exportTorrentFile(id: string): Promise<string | null> {
    const it = this.items.get(id) ?? this.seeds.get(id) ?? this.history.find((h) => h.id === id);
    if (!it) return Promise.resolve(null);
    return exportTorrentMeta(it.id, it.name, it.dir);
  }

  // Fetch the .torrent metadata for a magnet-only result (e.g. a search hit
  // that has never been downloaded) and export it to exportDir. If the metadata
  // is already cached from a prior download it is exported immediately without
  // touching the network. The torrent handle is destroyed as soon as metadata
  // arrives — no file content is downloaded.
  fetchAndExportTorrent(
    input: { id: string; name: string; magnet: string; private?: boolean },
    exportDir: string,
  ): Promise<string | null> {
    // Fast path: cached from a previous download.
    if (torrentMetaExists(input.id)) {
      return exportTorrentMeta(input.id, input.name, exportDir);
    }
    // If this torrent is already in the engine (downloading / seeding), its
    // metadata will arrive through the normal queue flow; don't double-add it.
    if (this.items.has(input.id) || this.seeds.has(input.id)) {
      return Promise.resolve(null);
    }
    return new Promise<string | null>((resolve) => {
      const tempKey = `__meta__${input.id}`;
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        this.engine.remove(tempKey);
        resolve(null);
      }, FETCH_METADATA_TIMEOUT_MS);
      this.engine.add(tempKey, input.magnet, exportDir, {
        onMetadata: (meta) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          // Tear down synchronously before any file data can be written.
          this.engine.remove(tempKey);
          void (async () => {
            if (meta.torrentFile) await saveTorrentMeta(input.id, meta.torrentFile);
            resolve(await exportTorrentMeta(input.id, input.name, exportDir));
          })();
        },
        onError: () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.engine.remove(tempKey);
          resolve(null);
        },
      }, undefined, input.private);
    });
  }

  cancel(id: string): void {
    if (!this.items.has(id)) return;
    this.engine.remove(id);
    this.items.delete(id);
    deleteTorrentMeta(id);
    this.changed();
    void this.persist();
    this.promote(); // a slot may have freed
    this.maybeStopPoll();
  }

  // Remove a torrent from the daemon entirely, wherever it lives (active
  // download, seed, or just history), and optionally delete its on-disk data.
  // Unlike cancel() (downloads only) or stopSeeding() (which leaves a paused
  // seed record behind), this forgets the torrent completely. Returns false if
  // the id is unknown.
  async remove(id: string, opts: { deleteFiles?: boolean } = {}): Promise<boolean> {
    const it = this.items.get(id);
    const seed = this.seeds.get(id);
    const hist = this.history.find((h) => h.id === id);
    if (!it && !seed && !hist) return false;

    const dir = it?.dir ?? seed?.dir ?? hist?.dir;
    const name = it?.name ?? seed?.name ?? hist?.name;

    // Tear down any live engine handle + in-memory record.
    if (it || seed) this.engine.remove(id);
    if (it) this.items.delete(id);
    if (seed) {
      this.seeds.delete(id);
      this.strayHits.delete(id);
      this.seedStartedAt.delete(id);
    }
    deleteTorrentMeta(id);
    this.removeHistory(id); // persists history

    if (opts.deleteFiles && dir && name) {
      await deleteSeedData(dir, name);
    }

    this.changed();
    void this.persist();
    void this.persistSeeds();
    if (it) this.promote(); // a download slot may have freed
    this.maybeStopPoll();
    return true;
  }

  retry(id: string): void {
    const it = this.items.get(id);
    if (!it || it.status !== "failed") return;
    it.error = undefined;
    // Respect the cap on retry: start if a slot is free, else queue.
    const start = this.maxDownloads === 0 || this.activeCount < this.maxDownloads;
    it.status = start ? "downloading" : "queued";
    if (start) {
      this.startEngine(it);
      this.ensurePoll();
    }
    this.changed();
    void this.persist();
  }

  retryFailed(): void {
    for (const it of [...this.items.values()]) {
      if (it.status === "failed") this.retry(it.id);
    }
  }

  getSeed(id: string): SeedItem | undefined {
    return this.seeds.get(id);
  }

  getSeeds(): SeedItem[] {
    return [...this.seeds.values()];
  }

  get seedingCount(): number {
    let n = 0;
    for (const s of this.seeds.values()) if (s.status === "seeding") n++;
    return n;
  }

  startSeeding(h: HistoryItem): void {
    if (this.seeds.get(h.id)?.status === "seeding") return;
    if (this.items.has(h.id)) return; // don't seed a file that's downloading

    const base: SeedItem = {
      id: h.id,
      name: h.name,
      source: h.source,
      magnet: h.magnet,
      dir: h.dir,
      sizeBytes: h.sizeBytes,
      status: "seeding",
      uploadSpeed: 0,
      uploaded: 0,
      peers: 0,
    };

    // Only hard guard we can make synchronously and portably: no magnet, no seed.
    // We do NOT guess the on-disk path (webtorrent sanitizes names per-OS); we
    // let it verify the real files and the poll safety-net flags a missing one.
    if (!h.magnet) {
      this.seeds.set(h.id, { ...base, status: "missing" });
      this.changed();
      void this.persistSeeds();
      return;
    }

    this.seeds.set(h.id, base);
    this.strayHits.set(h.id, 0);
    // No clock yet: the grace starts at onReady, after webtorrent has checked the
    // files on disk, however long a large torrent takes to get through that.
    this.seedStartedAt.set(h.id, null);
    try {
      this.attachSeed(h);
    } catch {
      // Same narrow case as startEngine: only a client that won't construct
      // lands here. Leave the seed paused so it stays visible and resumable.
      this.seeds.set(h.id, { ...base, status: "paused" });
      this.changed();
      void this.persistSeeds();
      return;
    }
    this.ensurePoll();
    this.changed();
    void this.persistSeeds();
  }

  private attachSeed(h: HistoryItem): void {
    // Seed from the stored .torrent metadata when we have it (verifies the local
    // file immediately, no swarm needed); fall back to the magnet otherwise.
    const source = (): string => (torrentMetaExists(h.id) ? torrentMetaPath(h.id) : h.magnet);
    // The user's trackers stay off a private torrent, as in startEngine.
    const announce = h.private ? [] : this.trackers;
    // Its files' times from the last check it passed, if any, mark it a seed:
    // checked in turn, and not at all while those times still hold.
    this.engine.add(h.id, source, h.dir, this.engineHandlers(h.id), announce, h.private, h.mtimes ?? []);
  }

  // A magnet says nothing about being private; its metadata does, and by then
  // the torrent is on the DHT, trading peer lists, and announced to the user's
  // trackers. So it is taken down the moment the flag is read and brought back
  // from its file, kept a moment ago: on its own trackers and nowhere else.
  // What already went out cannot be recalled, but it ends here instead of
  // lasting until the next launch. The same goes for a seed whose history
  // entry is older than the flag.
  private learnedPrivate(id: string, kept: Promise<void>): void {
    const it = this.items.get(id);
    if (it) {
      if (it.private) return;
      it.private = true;
      if (it.status !== "downloading") return;
      this.engine.remove(id);
      void kept.then(() => {
        if (this.items.get(id) === it && it.status === "downloading") this.startEngine(it);
      });
      return;
    }
    const h = this.history.find((entry) => entry.id === id);
    if (!h || h.private) return;
    h.private = true;
    void saveHistory(this.history).catch(() => {});
    const sd = this.seeds.get(id);
    if (sd?.status !== "seeding") return;
    this.engine.remove(id);
    // It is checked against the disk again, like any seed that starts.
    this.strayHits.set(id, 0);
    this.seedStartedAt.set(id, null);
    void kept.then(() => {
      if (this.seeds.get(id) !== sd || sd.status !== "seeding") return;
      try {
        this.attachSeed(h);
      } catch {}
    });
  }

  stopSeeding(id: string): void {
    const s = this.seeds.get(id);
    if (!s) return;
    this.engine.remove(id);
    this.strayHits.delete(id);
    this.seedStartedAt.delete(id);
    if (s.status === "seeding") {
      s.status = "paused";
      s.uploadSpeed = 0;
      s.peers = 0;
    }
    this.changed();
    void this.persistSeeds();
    this.maybeStopPoll();
  }

  toggleSeeding(h: HistoryItem): void {
    if (this.seeds.get(h.id)?.status === "seeding") this.stopSeeding(h.id);
    else this.startSeeding(h);
  }

  restoreSeeds(records: SeedRecord[], opts: RestoreOptions = {}): void {
    for (const r of records) {
      const h = this.history.find((x) => x.id === r.id);
      if (!h) continue;
      // Respect the persisted choice: resume seeders, but leave a paused seed
      // paused (and visibly so) instead of auto-starting it. In safe mode even
      // seeders come back paused, since re-seeding also feeds the engine.
      if (r.status === "seeding" && !opts.safe) this.startSeeding(h);
      else this.restorePaused(h);
    }
    if (opts.safe) void this.persistSeeds();
  }

  // Rebuild a paused seed from history without touching the engine, so it shows
  // as paused and stays off until the user presses p to resume it.
  private restorePaused(h: HistoryItem): void {
    if (this.seeds.has(h.id)) return;
    this.seeds.set(h.id, {
      id: h.id,
      name: h.name,
      source: h.source,
      magnet: h.magnet,
      dir: h.dir,
      sizeBytes: h.sizeBytes,
      status: "paused",
      uploadSpeed: 0,
      uploaded: 0,
      peers: 0,
    });
    this.changed();
  }

  private seedRecords(): SeedRecord[] {
    const out: SeedRecord[] = [];
    for (const s of this.seeds.values()) {
      // "missing" is a runtime detection (file gone); persist it as paused so we
      // remember the user had it without auto-seeding a file that isn't there.
      if (s.status === "seeding") out.push({ id: s.id, status: "seeding" });
      else out.push({ id: s.id, status: "paused" });
    }
    return out;
  }

  private persistSeeds(): Promise<void> {
    return saveSeeds(this.seedRecords()).catch(() => {});
  }

  restore(items: QueueItem[], opts: RestoreOptions = {}): void {
    if (opts.safe) {
      // Engines stay cold: pause everything that would have started and keep
      // the rest as saved, then persist so the paused state is the new truth.
      for (const raw of items) {
        if (raw.status === "downloading" || raw.status === "queued") raw.status = "paused";
        this.items.set(raw.id, raw);
      }
      this.changed();
      void this.persist();
      return;
    }
    let active = 0;
    for (const raw of items) {
      this.items.set(raw.id, raw);
      if (raw.status !== "downloading") continue;
      if (this.maxDownloads === 0 || active < this.maxDownloads) {
        this.startEngine(raw);
        active++;
      } else {
        // Over the cap on boot → hold as queued (promoted as slots free).
        raw.status = "queued";
      }
    }
    if (active > 0) this.ensurePoll();
    this.changed();
    // Fill any remaining slots from persisted "queued" items.
    this.promote();
  }

  restoreHistory(items: HistoryItem[]): void {
    this.history = items.slice(0, HISTORY_MAX);
  }

  getHistory(): HistoryItem[] {
    return this.history;
  }

  // Set (or with undefined, clear) the per-torrent seed limit on a download
  // still in flight or on a finished one. Returns false when the id is unknown
  // to both, so a caller can answer not-found without a second lookup. The
  // seed reaper reads the value from history, so a finished torrent's timer
  // changes on its next tick; an in-flight one carries the value into history
  // when it completes.
  setSeedTime(id: string, seedTimeMs: number | undefined): boolean {
    const it = this.items.get(id);
    if (it) {
      if (seedTimeMs === undefined) delete it.seedTimeMs;
      else it.seedTimeMs = seedTimeMs;
      void this.persist();
    }
    const h = this.history.find((x) => x.id === id);
    if (h) {
      if (seedTimeMs === undefined) delete h.seedTimeMs;
      else h.seedTimeMs = seedTimeMs;
      void saveHistory(this.history).catch(() => {});
    }
    if (!it && !h) return false;
    this.changed();
    return true;
  }

  private recordHistory(it: QueueItem): void {
    const rec: HistoryItem = {
      id: it.id,
      name: it.name,
      source: it.source,
      sizeBytes: it.totalBytes,
      magnet: it.magnet,
      dir: it.dir,
      completedAt: Date.now(),
      ...(it.seedTimeMs !== undefined ? { seedTimeMs: it.seedTimeMs } : {}),
      ...(it.private ? { private: true } : {}),
    };
    this.history = [rec, ...this.history.filter((h) => h.id !== it.id)].slice(0, HISTORY_MAX);
    void saveHistory(this.history).catch(() => {});
  }

  removeHistory(id: string): void {
    const next = this.history.filter((h) => h.id !== id);
    if (next.length === this.history.length) return;
    this.history = next;
    if (this.seeds.has(id)) {
      this.engine.remove(id);
      this.seeds.delete(id);
      this.strayHits.delete(id);
      this.seedStartedAt.delete(id);
      void this.persistSeeds();
      this.maybeStopPoll();
    }
    deleteTorrentMeta(id);
    void saveHistory(this.history).catch(() => {});
    this.changed();
  }

  clearHistory(): void {
    if (this.history.length === 0) return;
    for (const h of this.history) deleteTorrentMeta(h.id);
    this.history = [];
    if (this.seeds.size > 0) {
      for (const id of this.seeds.keys()) this.engine.remove(id);
      this.seeds.clear();
      this.strayHits.clear();
      this.seedStartedAt.clear();
      void this.persistSeeds();
      this.maybeStopPoll();
    }
    void saveHistory(this.history).catch(() => {});
    this.changed();
  }

  private changed(): void {
    this.emit("update");
  }

  private async persist(): Promise<void> {
    await saveQueue(this.getItems()).catch(() => {});
  }

  // Synchronously flush every state file from current memory. Used on quit so
  // nothing depends on in-flight async writes surviving the hard exit, and so
  // history / seeds can never be lost mid-write. Touches no engine state, so it
  // can never block shutdown.
  persistSync(): void {
    saveQueueSync(this.getItems());
    saveHistorySync(this.history);
    saveSeedsSync(this.seedRecords());
    // A clean flush doubles as proof this run did not die mid-restore, so the
    // crash-boot breaker stands down (see bootguard.ts).
    disarmBootMarker();
  }

  suspend(): void {
    // Keep active downloads as "downloading" so restore() resumes them on the
    // next launch (mirroring how seeds auto-restore); just zero the live stats.
    this.zeroLiveStats();
    this.persistSync();
    if (this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
    this.engine.destroy();
  }
}
