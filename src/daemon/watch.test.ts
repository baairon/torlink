import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import {
  createScanner,
  isWatchCandidate,
  firstMeaningfulLine,
  processFile,
  PROCESSED_DIR,
  FAILED_DIR,
} from "./watch";
import { deleteTorrentMeta } from "../download/persist";
import type { Runtime } from "./runtime";

const HASH = "abcdef0123456789abcdef0123456789abcdef01";
const MAGNET = `magnet:?xt=urn:btih:${HASH}&dn=Example`;

describe("isWatchCandidate", () => {
  it("accepts torrent/magnet/txt files", () => {
    expect(isWatchCandidate("Foo.torrent")).toBe(true);
    expect(isWatchCandidate("Foo.magnet")).toBe(true);
    expect(isWatchCandidate("Foo.txt")).toBe(true);
    expect(isWatchCandidate("Foo.MAGNET")).toBe(true);
  });
  it("ignores partial writes, dotfiles, and other extensions", () => {
    expect(isWatchCandidate("Foo.torrent.part")).toBe(false);
    expect(isWatchCandidate(".hidden.magnet")).toBe(false);
    expect(isWatchCandidate("movie.mkv")).toBe(false);
  });
});

describe("firstMeaningfulLine", () => {
  it("returns the first non-blank, non-comment line", () => {
    expect(firstMeaningfulLine("\n\n# a comment\n  magnet:?x  \nsecond")).toBe("magnet:?x");
  });
  it("returns null when there is nothing usable", () => {
    expect(firstMeaningfulLine("\n  \n# only a comment\n")).toBeNull();
  });
});

describe("watch folder", () => {
  let dir: string;
  let downloadDir: string;
  let add: ReturnType<typeof vi.fn>;
  let runtime: Runtime;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-watch-"));
    downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-dl-"));
    add = vi.fn();
    runtime = {
      queue: { has: () => false, add } as unknown as Runtime["queue"],
      downloadDir,
    };
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(downloadDir, { recursive: true, force: true }).catch(() => {});
  });

  it("waits for a .torrent to stop growing before adding it once", async () => {
    const scan = createScanner(runtime, dir);
    const file = path.join(dir, "drop.torrent");
    const torrent = `d4:infod6:lengthi4e4:name8:test.txt12:piece lengthi16384e6:pieces20:${"p".repeat(20)}ee`;
    // A coarse filesystem timestamp can stay the same across both writes.
    await fs.writeFile(file, torrent.slice(0, 10));
    await fs.utimes(file, 1000, 1000);
    await scan();
    expect(await fs.readdir(dir)).toEqual(["drop.torrent"]);

    await fs.appendFile(file, torrent.slice(10));
    await fs.utimes(file, 1000, 1000);
    await scan();
    expect(add).not.toHaveBeenCalled();
    await scan();
    await scan();
    expect(add).toHaveBeenCalledOnce();
    deleteTorrentMeta(add.mock.calls[0]![0].id);
    expect(await fs.readdir(dir)).toEqual([PROCESSED_DIR]);
  });

  it("waits through a same-size rewrite without delaying a stable invalid file", async () => {
    const scan = createScanner(runtime, dir);
    const file = path.join(dir, "drop.txt");
    await fs.writeFile(file, "x".repeat(HASH.length));
    await fs.utimes(file, 1000, 1000);
    await fs.writeFile(path.join(dir, "junk.txt"), "invalid");
    await scan();

    await fs.writeFile(file, HASH);
    await fs.utimes(file, 2000, 2000);
    await scan();
    expect(add).not.toHaveBeenCalled();
    expect(await fs.readdir(path.join(dir, FAILED_DIR))).toHaveLength(1);
    await scan();
    expect(add).toHaveBeenCalledOnce();
  });

  it("adds a magnet from a .magnet file and archives it to .processed", async () => {
    await fs.writeFile(path.join(dir, "drop.magnet"), `${MAGNET}\n`);
    const outcome = await processFile(runtime, dir, "drop.magnet");
    expect(outcome).toBe("added");
    expect(add).toHaveBeenCalledOnce();
    // Original is gone; a timestamped copy lands in .processed.
    expect(await fs.readdir(dir)).not.toContain("drop.magnet");
    const archived = await fs.readdir(path.join(dir, PROCESSED_DIR));
    expect(archived.some((f) => f.endsWith("drop.magnet"))).toBe(true);
  });

  it("routes an unparseable file to .failed without adding", async () => {
    await fs.writeFile(path.join(dir, "junk.txt"), "not a magnet at all");
    const outcome = await processFile(runtime, dir, "junk.txt");
    expect(outcome).toBe("invalid");
    expect(add).not.toHaveBeenCalled();
    const failed = await fs.readdir(path.join(dir, FAILED_DIR));
    expect(failed.some((f) => f.endsWith("junk.txt"))).toBe(true);
  });
});
