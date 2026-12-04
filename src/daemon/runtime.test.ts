import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { addInput, type Runtime } from "./runtime";
import { deleteTorrentMeta, torrentMetaPath } from "../download/persist";

const HASH = "abcdef0123456789abcdef0123456789abcdef01";
const MAGNET = `magnet:?xt=urn:btih:${HASH}&dn=Example`;

// A whole .torrent in plain text: one tracker, one file, and the private flag
// when asked for.
const OWN = "http://own.example.org/announce?pk=xyz";
const torrent = (isPrivate = false): Buffer =>
  Buffer.from(
    `d8:announce${OWN.length}:${OWN}4:infod6:lengthi1024e4:name11:runtime.bin12:piece lengthi16384e` +
      `6:pieces20:${"p".repeat(20)}${isPrivate ? "7:privatei1e" : ""}ee`,
  );

// A stand-in for DownloadQueue that records adds without spinning up webtorrent.
function fakeRuntime(dir: string, has = false): { runtime: Runtime; add: ReturnType<typeof vi.fn> } {
  const add = vi.fn();
  const runtime = {
    queue: { has: () => has, add } as unknown as Runtime["queue"],
    downloadDir: dir,
  };
  return { runtime, add };
}

describe("addInput", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-rt-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it("adds a magnet keyed by its info hash", async () => {
    const { runtime, add } = fakeRuntime(dir);
    expect(await addInput(runtime, MAGNET)).toBe("added");
    expect(add).toHaveBeenCalledWith(
      { id: HASH, name: "Example", magnet: MAGNET },
      dir,
    );
  });

  it("adds a bare info hash", async () => {
    const { runtime, add } = fakeRuntime(dir);
    expect(await addInput(runtime, HASH)).toBe("added");
    expect(add).toHaveBeenCalledOnce();
  });

  it("reports a duplicate without adding", async () => {
    const { runtime, add } = fakeRuntime(dir, true);
    expect(await addInput(runtime, MAGNET)).toBe("duplicate");
    expect(add).not.toHaveBeenCalled();
  });

  it("reports invalid input without adding or throwing", async () => {
    const { runtime, add } = fakeRuntime(dir);
    expect(await addInput(runtime, "not a magnet")).toBe("invalid");
    expect(add).not.toHaveBeenCalled();
  });

  // What the queue was handed, and the .torrent kept for it (then cleared).
  const added = async (add: ReturnType<typeof vi.fn>): Promise<{ input: Record<string, unknown>; kept: Buffer | null }> => {
    const input = add.mock.calls[0]![0] as Record<string, unknown>;
    const file = torrentMetaPath(String(input.id));
    const kept = await fs.readFile(file).catch(() => null);
    deleteTorrentMeta(String(input.id));
    return { input, kept };
  };

  it("keeps a .torrent it is handed, and holds a private one to its own tracker", async () => {
    const { runtime, add } = fakeRuntime(dir);
    const file = path.join(dir, "closed.torrent");
    await fs.writeFile(file, torrent(true));
    expect(await addInput(runtime, file, { allowTorrentPath: true })).toBe("added");
    const { input, kept } = await added(add);
    expect(input).toEqual({
      id: expect.stringMatching(/^[a-f0-9]{40}$/),
      name: "runtime.bin",
      magnet: `magnet:?xt=urn:btih:${String(input.id)}&dn=runtime.bin&tr=${encodeURIComponent(OWN)}`,
      private: true,
    });
    expect(kept?.equals(torrent(true))).toBe(true);
  });

  it("takes the bytes of a .torrent, the way an upload arrives", async () => {
    const { runtime, add } = fakeRuntime(dir);
    expect(await addInput(runtime, new Uint8Array(torrent()), { seedTimeMs: 5 })).toBe("added");
    const { input, kept } = await added(add);
    expect(input).toMatchObject({ name: "runtime.bin", seedTimeMs: 5 });
    expect(input).not.toHaveProperty("private");
    expect(input.magnet).toContain("opentrackr");
    expect(kept?.equals(torrent())).toBe(true);
    expect(await addInput(runtime, new Uint8Array(Buffer.from("not a torrent")))).toBe("invalid");
  });

  it("follows a torrent link, to the file or on to a magnet, and fails soft", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/dl/1.torrent") res.end(torrent(true));
      else if (req.url === "/dl/2") res.writeHead(302, { Location: MAGNET }).end();
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      // Ends in .torrent and is still a link, not a path: no opt-in needed.
      const file = fakeRuntime(dir);
      expect(await addInput(file.runtime, ` ${base}/dl/1.torrent `)).toBe("added");
      const { input, kept } = await added(file.add);
      expect(input).toMatchObject({ name: "runtime.bin", private: true });
      expect(kept?.equals(torrent(true))).toBe(true);

      const magnet = fakeRuntime(dir);
      expect(await addInput(magnet.runtime, `${base}/dl/2`)).toBe("added");
      expect(magnet.add).toHaveBeenCalledWith({ id: HASH, name: "Example", magnet: MAGNET }, dir);

      const missing = fakeRuntime(dir);
      expect(await addInput(missing.runtime, `${base}/dl/3`)).toBe("invalid");
      expect(missing.add).not.toHaveBeenCalled();

      // Held to the info hash the caller named beside the link.
      const other = fakeRuntime(dir);
      expect(await addInput(other.runtime, `${base}/dl/2`, { expect: "f".repeat(40) })).toBe("invalid");
      expect(other.add).not.toHaveBeenCalled();
      const same = fakeRuntime(dir);
      expect(await addInput(same.runtime, `${base}/dl/2`, { expect: HASH })).toBe("added");

      const known = fakeRuntime(dir, true);
      expect(await addInput(known.runtime, `${base}/dl/2`)).toBe("duplicate");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("rejects a .torrent file path unless the caller opts in", async () => {
    const { runtime, add } = fakeRuntime(dir);
    const file = path.join(dir, "example.torrent");
    expect(await addInput(runtime, file)).toBe("invalid");
    expect(add).not.toHaveBeenCalled();
    // Opted in (the watch folder), a bad file still fails soft as invalid.
    expect(await addInput(runtime, file, { allowTorrentPath: true })).toBe("invalid");
  });
});
