import { afterEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import createTorrent from "create-torrent";
import WebTorrent, { type Torrent } from "webtorrent";
import { fileTimes } from "./engine";

// The check a seed is spared rests on what webtorrent does with the times it is
// handed (its fileModtimes option), so it runs here against the real library:
// an upgrade that drops or changes that fails this, not someone's seeds.
// Nothing leaves this machine: the payload is random bytes, the torrent names
// no tracker, and the client has trackers, the DHT, local discovery, port
// mapping and uTP off.
const QUIET = { tracker: false, dht: false, lsd: false, natUpnp: false, natPmp: false, utp: false };
const SIZE = 256 * 1024;
// Whole seconds, so every filesystem and platform hands back exactly these.
const THEN = new Date(1_700_000_000_000);
const LATER = new Date(1_700_000_100_000);

describe("what webtorrent checks when a seed starts", () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
  });

  it(
    "takes files whose modified times still hold as they are, and hashes them again once one moved",
    { timeout: 60_000, retry: 1 },
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-recheck-"));
      cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
      const dir = path.join(root, "seed");
      await fs.mkdir(dir);
      const payload = path.join(dir, "payload.bin");
      await fs.writeFile(payload, crypto.randomBytes(SIZE));
      await fs.utimes(payload, THEN, THEN);
      const file = path.join(root, "payload.torrent");
      await fs.writeFile(
        file,
        await new Promise<Uint8Array>((resolve, reject) =>
          createTorrent(payload, { announce: [] }, (err, torrent) => (err ? reject(err) : resolve(torrent))),
        ),
      );

      // One start of the seed, through its check, then down again so the file
      // is free to be changed.
      const start = async (times?: number[]): Promise<{ progress: number; times: number[] | null }> => {
        const client = new WebTorrent(QUIET);
        const stop = (): Promise<void> => new Promise((resolve) => client.destroy(() => resolve()));
        cleanups.push(stop);
        const torrent: Torrent = client.add(file, { path: dir, ...(times ? { fileModtimes: times } : {}) });
        await new Promise<void>((resolve) => torrent.once("ready", () => resolve()));
        const seen = { progress: torrent.progress, times: await fileTimes(torrent) };
        await stop();
        return seen;
      };

      const first = await start();
      expect(first).toEqual({ progress: 1, times: [THEN.getTime()] });
      const times = first.times!;

      // A byte goes bad without the file's time moving: only hashing could
      // tell, so a start that calls it whole did not hash.
      const bytes = await fs.readFile(payload);
      bytes[SIZE / 2] = bytes[SIZE / 2]! ^ 0xff;
      await fs.writeFile(payload, bytes);
      await fs.utimes(payload, THEN, THEN);
      expect((await start(times)).progress).toBe(1);

      // The time moved: the check is back, and finds the piece.
      await fs.utimes(payload, LATER, LATER);
      expect((await start(times)).progress).toBeLessThan(1);

      // A file that is gone has no time, and the list is not kept without it.
      await fs.rm(payload);
      expect(await start(times)).toEqual({ progress: 0, times: null });
    },
  );
});
