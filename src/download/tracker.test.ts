import { afterEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import createTorrent from "create-torrent";
import WebTorrent, { type Torrent } from "webtorrent";
import { announceStop, muteRepeatCompleted } from "./engine";

// The two places the engine leans on the order webtorrent does its own work in
// (announceStop and muteRepeatCompleted), run against the real library, so an
// upgrade that changes that order fails here instead of in someone's ratio.
// Nothing leaves this machine: the tracker is a server on 127.0.0.1, the
// payload is random bytes, and the clients have the DHT, local discovery, port
// mapping and uTP off.
const QUIET = {
  dht: false,
  lsd: false,
  natUpnp: false,
  natPmp: false,
  utp: false,
  tracker: { wrtc: false },
};
const SIZE = 256 * 1024;

interface Heard {
  port: number;
  event: string;
  uploaded: number;
  downloaded: number;
  left: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const once = (torrent: Torrent, event: string): Promise<void> =>
  new Promise((resolve) => torrent.once(event, () => resolve()));
async function until(met: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!met()) {
    if (Date.now() > deadline) throw new Error("waited too long");
    await sleep(25);
  }
}

// A tracker that writes down every announce and hands out no peers.
async function tracker(): Promise<{ heard: Heard[]; url: string; close: () => Promise<void> }> {
  const heard: Heard[] = [];
  const server = http.createServer((req, res) => {
    const asked = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    const n = (key: string): number => Number(asked.get(key));
    heard.push({
      port: n("port"),
      event: asked.get("event") ?? "",
      uploaded: n("uploaded"),
      downloaded: n("downloaded"),
      left: n("left"),
    });
    res.end("d8:intervali1800e5:peers0:e");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    heard,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/announce`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

describe("what a tracker hears from webtorrent itself", () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
  });

  it(
    "hears a whole seed start without a second finish, and stop with what it uploaded",
    { timeout: 60_000, retry: 1 },
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-tracker-"));
      cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
      const seedDir = path.join(root, "seed");
      const leechDir = path.join(root, "leech");
      await fs.mkdir(seedDir);
      await fs.mkdir(leechDir);
      const payload = path.join(seedDir, "payload.bin");
      await fs.writeFile(payload, crypto.randomBytes(SIZE));

      const { heard, url, close } = await tracker();
      cleanups.push(close);
      const from = (port: number): Heard[] => heard.filter((h) => h.port === port);

      const file = path.join(root, "payload.torrent");
      await fs.writeFile(
        file,
        await new Promise<Uint8Array>((resolve, reject) =>
          createTorrent(payload, { private: true, announce: [url] }, (err, torrent) =>
            err ? reject(err) : resolve(torrent),
          ),
        ),
      );

      const start = (dir: string): { client: WebTorrent; torrent: Torrent } => {
        const client = new WebTorrent(QUIET);
        cleanups.push(() => new Promise<void>((resolve) => client.destroy(() => resolve())));
        const torrent = client.add(file, { path: dir, private: true });
        // As the engine's own done handler does.
        torrent.on("done", () => muteRepeatCompleted(torrent));
        return { client, torrent };
      };

      // A seed that is whole when it starts says so once. Left alone,
      // webtorrent follows "started" with "completed" on every such start.
      const seed = start(seedDir);
      await once(seed.torrent, "done");
      const seedPort = seed.client.torrentPort;
      await until(() => from(seedPort).length > 0);
      await sleep(500);
      expect(from(seedPort)).toEqual([
        { port: seedPort, event: "started", uploaded: 0, downloaded: SIZE, left: 0 },
      ]);

      // Someone takes all of it from the seed, and that finish is reported.
      const leech = start(leechDir);
      leech.torrent.once("ready", () => leech.torrent.addPeer(`127.0.0.1:${seedPort}`));
      await once(leech.torrent, "done");
      const leechPort = leech.client.torrentPort;
      await until(() => from(leechPort).some((h) => h.event === "completed"));

      // The seed goes down the way the engine takes one down. Left alone, the
      // one stop webtorrent sends reads uploaded=0.
      announceStop(seed.torrent);
      await new Promise<void>((resolve) => seed.client.destroy(() => resolve()));
      await until(() => from(seedPort).some((h) => h.event === "stopped"));
      const stops = from(seedPort).filter((h) => h.event === "stopped");
      expect(stops).toHaveLength(1);
      expect(stops[0]!.uploaded).toBeGreaterThanOrEqual(SIZE);
      expect(stops[0]!.left).toBe(0);
    },
  );
});
