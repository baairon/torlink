import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  deleteTorrentMeta,
  exportTorrentMeta,
  keepTorrent,
  saveTorrentMeta,
  torrentExportName,
  torrentMetaExists,
  torrentMetaPath,
} from "./persist";

describe("torrent metadata export", () => {
  it("builds a safe .torrent filename from a torrent name", () => {
    expect(torrentExportName('Bad:/Name?* "Final". ', "abc123")).toBe(
      "Bad Name Final.torrent",
    );
    expect(torrentExportName("   ", "abc123")).toBe("abc123.torrent");
  });

  it("copies cached .torrent metadata into the requested folder", async () => {
    const id = `export-${Date.now()}`;
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-export-"));
    const data = new Uint8Array([1, 2, 3, 4]);
    try {
      await saveTorrentMeta(id, data);

      const file = await exportTorrentMeta(id, "Some/Torrent", outDir);

      expect(file).toBe(path.join(outDir, "Some Torrent.torrent"));
      await expect(fs.readFile(file!)).resolves.toEqual(Buffer.from(data));
    } finally {
      deleteTorrentMeta(id);
      await fs.rm(outDir, { recursive: true, force: true });
    }
  });

  it("returns null when metadata has not arrived yet", async () => {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-export-missing-"));
    try {
      await expect(exportTorrentMeta("missing", "Missing", outDir)).resolves.toBeNull();
    } finally {
      await fs.rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("keepTorrent", () => {
  const base = { name: "Kept", magnet: "magnet:?xt=urn:btih:kept" };

  it("stores the .torrent it came from before handing the queue its input", async () => {
    const id = `keep-${Date.now()}`;
    const data = new Uint8Array([100, 1, 2, 3]);
    try {
      const input = await keepTorrent({ ...base, infoHash: id, torrentFile: data, private: true });
      expect(input).toEqual({ id, ...base, private: true });
      await expect(fs.readFile(torrentMetaPath(id))).resolves.toEqual(Buffer.from(data));
    } finally {
      deleteTorrentMeta(id);
    }
  });

  it("passes a plain magnet through and stores nothing", async () => {
    const id = `keep-magnet-${Date.now()}`;
    expect(await keepTorrent({ ...base, infoHash: id })).toEqual({ id, ...base });
    expect(torrentMetaExists(id)).toBe(false);
  });
});
