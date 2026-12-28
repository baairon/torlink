// Headless watch-folder mode: torlnk watches a directory and downloads any
// torrent dropped into it. This is the "blackhole" pattern torrent clients use
// so other tools (a seedbox web app, a script, curl) can hand off a torrent by
// writing a file: no keypress, no TUI. Drop a `.torrent` file, or a `.magnet`
// / `.txt` file whose contents are a magnet URI, a bare info hash or a link to
// a `.torrent`.

import { promises as fs } from "node:fs";
import path from "node:path";
import { startRuntime, addInput, type Runtime, type AddOutcome } from "./runtime";
import { startSeedReaper } from "./seed-reaper";
import { logNetwork } from "../download/network";

// Subfolders the watcher moves handled files into, so each is processed once and
// the drop folder stays tidy. Leading dots keep them out of the way and out of
// its own scans.
export const PROCESSED_DIR = ".processed";
export const FAILED_DIR = ".failed";

// Files we act on. A `.torrent` is handed off by path; `.magnet` / `.txt` hold a
// magnet URI or bare info hash as text. Everything else (partial writes ending
// in `.part`, the move-target subfolders, dotfiles) is ignored.
export function isWatchCandidate(name: string): boolean {
  if (name.startsWith(".")) return false;
  if (/\.part$/i.test(name)) return false;
  return /\.(torrent|magnet|txt)$/i.test(name);
}

// A dropped text file may have a trailing newline, comments, or blank lines.
// Take the first non-empty, non-comment line as the magnet, info hash or link.
export function firstMeaningfulLine(text: string): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith("#")) return line;
  }
  return null;
}

function log(message: string): void {
  const stamp = new Date().toISOString();
  console.log(`[torlnk watch] ${stamp} ${message}`);
}

async function moveInto(dir: string, sub: string, name: string): Promise<void> {
  const destDir = path.join(dir, sub);
  await fs.mkdir(destDir, { recursive: true }).catch(() => {});
  // Prefix with a timestamp so re-dropping a same-named file never clobbers a
  // previous one in the archive folder.
  const dest = path.join(destDir, `${Date.now()}-${name}`);
  await fs.rename(path.join(dir, name), dest).catch(() => {});
}

async function resolveInput(dir: string, name: string): Promise<string | null> {
  const full = path.join(dir, name);
  if (/\.torrent$/i.test(name)) return full; // handed off by path
  const text = await fs.readFile(full, "utf8").catch(() => "");
  return firstMeaningfulLine(text);
}

// Process one candidate file: add it, then archive it by outcome. Returns the
// outcome for logging/tests. Never throws — a bad file must not stop the loop.
export async function processFile(runtime: Runtime, dir: string, name: string): Promise<AddOutcome> {
  const input = await resolveInput(dir, name);
  let outcome: AddOutcome;
  try {
    outcome = input ? await addInput(runtime, input, { allowTorrentPath: true }) : "invalid";
  } catch {
    outcome = "invalid";
  }
  await moveInto(dir, outcome === "invalid" ? FAILED_DIR : PROCESSED_DIR, name);
  return outcome;
}

// A nonempty file may still be copying. Wait for two matching polls before
// reading it. Keeping only the last poll also forgets files that disappeared.
export function createScanner(runtime: Runtime, dir: string) {
  let pending = new Map<string, { size: number; mtimeMs: number }>();
  return async function scanOnce(): Promise<void> {
    const previous = pending;
    pending = new Map();
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of entries) {
      if (!isWatchCandidate(name)) continue;
      const stat = await fs.stat(path.join(dir, name)).catch(() => null);
      if (!stat || !stat.isFile() || stat.size === 0) continue;
      const last = previous.get(name);
      if (!last || last.size !== stat.size || last.mtimeMs !== stat.mtimeMs) {
        pending.set(name, { size: stat.size, mtimeMs: stat.mtimeMs });
        continue;
      }
      const outcome = await processFile(runtime, dir, name);
      log(`${outcome}: ${name}`);
    }
  };
}

const POLL_MS = 2000;

// fs.watch is unreliable across platforms (misses events, fires twice, no
// recursion guarantees), so we poll — dead simple and identical on every OS.
export interface WatchOptions {
  playlist?: boolean;
  seedTimeMs?: number;
  deleteFiles?: boolean;
}

export async function runWatch(
  watchDir: string,
  downloadDir?: string,
  options: WatchOptions = {},
): Promise<void> {
  const dir = path.resolve(watchDir);
  await fs.mkdir(dir, { recursive: true }).catch(() => {});

  const runtime = await startRuntime(downloadDir, { playlist: options.playlist });
  runtime.queue.on("completed", (name: string) => log(`done, now seeding: ${name}`));
  logNetwork(runtime.queue, log);

  // Always on: with no --seed-time it only acts on torrents that carry their
  // own limit (set over the API), and does nothing at all otherwise.
  startSeedReaper(runtime.queue, options.seedTimeMs ?? 0, { deleteFiles: options.deleteFiles, log });

  log(`watching ${dir}`);
  log(`downloads -> ${runtime.downloadDir}`);

  const scanOnce = createScanner(runtime, dir);
  await scanOnce();
  // Serialize scans: one in flight at a time so a slow add never overlaps itself.
  let scanning = false;
  const timer = setInterval(() => {
    if (scanning) return;
    scanning = true;
    void scanOnce().finally(() => {
      scanning = false;
    });
  }, POLL_MS);

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      clearInterval(timer);
      runtime.queue.suspend();
      resolve();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}
