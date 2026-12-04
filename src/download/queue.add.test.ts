import { beforeEach, describe, it, expect, vi } from "vitest";
import { DownloadQueue } from "./queue";
import type { AddHandlers } from "./engine";
import type { QueueItem } from "./types";

// add() drives the engine, which would spin up webtorrent and touch the
// network. Stub it (the way clipboard.test.ts stubs node:child_process) so
// these tests cover the queue's own bookkeeping. Kept out of queue.test.ts,
// whose tests prove they never reach the engine by construction.
// Every engine.add, as the queue made it: (id, source, dir, handlers, announce,
// isPrivate).
const engineAdds = vi.hoisted(() => [] as unknown[][]);

vi.mock("./engine", () => ({
  TorrentEngine: class {
    add(...args: unknown[]): void {
      engineAdds.push(args);
    }
    remove(): void {}
    stats(): undefined {
      return undefined;
    }
    destroy(): void {}
  },
}));

function failedItem(over: Partial<QueueItem> = {}): QueueItem {
  return {
    id: "t1",
    name: "Some Torrent",
    magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
    dir: "/downloads/a",
    status: "failed",
    progress: 40,
    totalBytes: 100,
    downloadedBytes: 40,
    speed: 0,
    peers: 0,
    error: "boom",
    addedAt: 1,
    ...over,
  };
}

const input = { id: "t1", name: "Some Torrent", magnet: failedItem().magnet };

describe("DownloadQueue.add retry semantics", () => {
  it("re-adds a failed item into the newly requested dir, dropping stale resume progress", () => {
    const q = new DownloadQueue();
    q.restore([failedItem()]);
    q.add(input, "/downloads/b");
    const it = q.getItems()[0]!;
    expect(it.status).toBe("downloading");
    expect(it.dir).toBe("/downloads/b");
    expect(it.progress).toBe(0);
    expect(it.downloadedBytes).toBe(0);
    expect(it.error).toBeUndefined();
    q.suspend();
  });

  it("keeps resume progress when a failed item retries into the same dir", () => {
    const q = new DownloadQueue();
    q.restore([failedItem()]);
    q.add(input, "/downloads/a");
    const it = q.getItems()[0]!;
    expect(it.status).toBe("downloading");
    expect(it.dir).toBe("/downloads/a");
    expect(it.progress).toBe(40);
    expect(it.downloadedBytes).toBe(40);
    q.suspend();
  });

  it("leaves an active download untouched when re-added with a different dir", () => {
    const q = new DownloadQueue();
    q.restore([failedItem({ status: "downloading", error: undefined })]);
    q.add(input, "/downloads/b");
    const it = q.getItems()[0]!;
    expect(it.dir).toBe("/downloads/a");
    expect(it.progress).toBe(40);
    q.suspend();
  });
});

describe("DownloadQueue private torrents", () => {
  const OWN = "http://own.example.org/announce?pk=xyz";
  const MINE = "udp://mine.example.org:1337/announce";
  const magnet = (hash: string): string =>
    `magnet:?xt=urn:btih:${hash.repeat(40)}&tr=${encodeURIComponent(OWN)}`;
  // What the engine was last told for a torrent: its announce list and flag.
  const told = (id: string): { announce: unknown; private: unknown } => {
    const call = engineAdds.findLast((c) => c[0] === id)!;
    return { announce: call[4], private: call[5] };
  };
  const handlers = (id: string): AddHandlers =>
    engineAdds.findLast((c) => c[0] === id)![3] as AddHandlers;
  const queue = (): DownloadQueue => {
    const q = new DownloadQueue({ playlist: false });
    q.setTrackers([MINE]);
    return q;
  };

  beforeEach(() => {
    engineAdds.length = 0;
  });

  it("announces a private torrent to its own trackers only, and a public one as before", () => {
    const q = queue();
    q.add({ id: "pub", name: "Public", magnet: magnet("a") }, "/downloads/a");
    expect(told("pub")).toEqual({ announce: [OWN, MINE], private: undefined });
    expect(q.getItems()[0]).not.toHaveProperty("private");

    q.add({ id: "priv", name: "Private", magnet: magnet("b"), private: true }, "/downloads/a");
    expect(told("priv")).toEqual({ announce: [], private: true });
    expect(q.getItems().find((i) => i.id === "priv")!.private).toBe(true);
    q.suspend();
  });

  it("fetches a private torrent's metadata for export with the flag on", () => {
    const q = queue();
    void q.fetchAndExportTorrent({ id: "x".repeat(40), name: "Export", magnet: magnet("e"), private: true }, "/out");
    void q.fetchAndExportTorrent({ id: "y".repeat(40), name: "Open", magnet: magnet("f") }, "/out");
    expect(told(`__meta__${"x".repeat(40)}`)).toEqual({ announce: undefined, private: true });
    expect(told(`__meta__${"y".repeat(40)}`)).toEqual({ announce: undefined, private: undefined });
    q.suspend();
  });

  it("learns a magnet's torrent is private from its metadata, and holds to it from the next start", () => {
    const q = queue();
    q.add({ id: "m", name: "Magnet", magnet: magnet("c") }, "/downloads/a");
    expect(told("m").private).toBeUndefined();
    handlers("m").onMetadata?.({ name: "Magnet", total: 10, files: 1, private: true });
    expect(q.getItems()[0]!.private).toBe(true);

    q.pause("m");
    q.resume("m");
    expect(engineAdds).toHaveLength(2);
    expect(told("m")).toEqual({ announce: [], private: true });
    q.suspend();
  });

  it("stays private after a restart, through seeding, and on a re-download from history", () => {
    const q = queue();
    q.restore([
      failedItem({ id: "r", magnet: magnet("d"), status: "downloading", error: undefined, private: true }),
    ]);
    expect(told("r")).toEqual({ announce: [], private: true });

    handlers("r").onDone?.();
    const done = q.getHistory()[0]!;
    expect(done).toMatchObject({ id: "r", private: true });

    q.stopSeeding("r");
    q.startSeeding(done);
    expect(told("r")).toEqual({ announce: [], private: true });

    // History hands back only the magnet; the flag comes from the entry.
    q.add({ id: "r", name: done.name, magnet: done.magnet }, "/downloads/a");
    expect(q.getItems()[0]!.private).toBe(true);
    expect(told("r")).toEqual({ announce: [], private: true });
    q.suspend();
  });

  it("seeds a public torrent with the user's trackers, as before", () => {
    const q = queue();
    q.add({ id: "s", name: "Seed", magnet: magnet("e") }, "/downloads/a");
    handlers("s").onDone?.();
    const done = q.getHistory()[0]!;
    expect(done).not.toHaveProperty("private");
    q.stopSeeding("s");
    q.startSeeding(done);
    expect(told("s")).toEqual({ announce: [MINE], private: undefined });
    q.suspend();
  });
});
