import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { App } from "./App";
import { KEY, renderUI, type RenderedUI } from "./testHarness";
import { deleteTorrentMeta, torrentMetaPath } from "../download/persist";
import { SOURCES } from "../sources/registry";
import type { TorrentResult } from "../sources/types";

// The whole app over a real queue, with only the edges stubbed: no torrent
// client, no saved state, no search. What is left is what a key press does.
const world = vi.hoisted(() => ({
  search: null as unknown,
  dir: "",
  // Every engine.add: (id, source, dir, handlers, announce, isPrivate).
  adds: [] as unknown[][],
}));

vi.mock("./hooks/useConcurrentSearch", () => ({ useConcurrentSearch: () => world.search }));
// Both of these write to the real terminal.
vi.mock("./hooks/useMouseWheel", () => ({ useMouseWheel: () => {} }));
vi.mock("./components/TabTitle", () => ({ TabTitle: () => null }));
vi.mock("../update/version", () => ({ fetchLatestVersion: async () => null, isNewer: () => false }));
vi.mock("../download/engine", () => ({
  TorrentEngine: class {
    add(...args: unknown[]): void {
      world.adds.push(args);
    }
    remove(): void {}
    stats(): undefined {
      return undefined;
    }
    destroy(): void {}
  },
}));
vi.mock("../config/config", async (original) => ({
  ...(await original<typeof import("../config/config")>()),
  loadConfig: async () => ({ downloadDir: world.dir, trackers: ["udp://mine.example.org:1337/announce"] }),
  saveConfig: async () => {},
}));
vi.mock("../download/persist", async (original) => ({
  ...(await original<typeof import("../download/persist")>()),
  loadQueue: async () => [],
  loadSeeds: async () => [],
  saveQueue: async () => {},
  saveQueueSync: () => {},
  saveSeeds: async () => {},
  saveSeedsSync: () => {},
}));
vi.mock("../download/history", async (original) => ({
  ...(await original<typeof import("../download/history")>()),
  loadHistory: async () => [],
}));
vi.mock("../download/bootguard", () => ({
  BOOT_SETTLE_MS: 0,
  armBootMarker: () => {},
  disarmBootMarker: () => {},
  wasBootInterrupted: () => false,
}));

const OWN = "http://own.example.org/announce?pk=xyz";
const TORRENT = Buffer.from(
  `d8:announce${OWN.length}:${OWN}4:infod6:lengthi1024e4:name7:app.bin12:piece lengthi16384e` +
    `6:pieces20:${"p".repeat(20)}7:privatei1eee`,
);

let server: http.Server;
let base: string;
let requests: string[];
// Set while /dl/slow is holding its answer back; calling it sends the file.
let release: (() => void) | null = null;
let ui: RenderedUI | null = null;
const kept: string[] = [];

beforeAll(async () => {
  world.dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-app-"));
  server = http.createServer((req, res) => {
    requests.push(req.url ?? "");
    if (req.url?.startsWith("/dl/good")) res.end(TORRENT);
    else if (req.url?.startsWith("/dl/slow")) release = () => res.end(TORRENT);
    else res.writeHead(403).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  ui?.unmount();
  ui = null;
  for (const id of kept.splice(0)) deleteTorrentMeta(id);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(world.dir, { recursive: true, force: true });
});

// A whole app and a real request sit behind each step, so every wait gets
// longer than the default second.
const NL = String.fromCharCode(10);
const until = <T,>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 5000 });

const row = (key: string, name: string, link: string): TorrentResult => ({
  infoHash: `link:${key.repeat(16)}`,
  name,
  source: "yts",
  sizeBytes: 1024,
  seeders: 5,
  leechers: 0,
  magnet: "",
  link,
});

// Up to a results list, by default one holding a row whose .torrent can be
// read and a row whose link is refused. `onSplash` runs before the search is
// sent, while the splash is still up.
async function open(
  rows?: TorrentResult[],
  startupNotice?: string,
  onSplash?: () => Promise<void>,
): Promise<RenderedUI> {
  world.adds.length = 0;
  requests = [];
  release = null;
  const perSource = Object.fromEntries(
    SOURCES.map((s) => [s.id, { loading: false, error: null, code: null, count: 0 }]),
  );
  world.search = {
    results: rows ?? [
      row("a", "row with a refused link", `${base}/dl/bad?key=s3cret`),
      row("b", "row with a good link", `${base}/dl/good?key=s3cret`),
    ],
    perSource,
    loading: false,
    done: SOURCES.length,
    total: SOURCES.length,
  };
  const u = renderUI(<App startupNotice={startupNotice} />, { cols: 120, rows: 40 });
  ui = u;
  await until(() => expect(u.frame()).toContain("Search, paste a magnet"));
  u.press("linux");
  await until(() => expect(u.frame()).toContain("linux"));
  await onSplash?.();
  u.press(KEY.enter);
  await until(() => expect(u.frame()).toContain(`Results (${rows?.length ?? 2})`));
  return u;
}

const added = (): unknown[] | undefined => world.adds.find((c) => String(c[0]).length === 40);
// The line of the list a row is on (a notice can name the row too; it has no size).
const lineOf = (u: RenderedUI, name: string): string | undefined =>
  u.frame().split(NL).find((l) => l.includes(name) && l.includes("1.00 KB"));

describe("App, adding a row through its .torrent file", () => {
  it("reads the file on d, queues the torrent it describes, and keeps it private", async () => {
    const u = await open();
    u.press("j");
    await until(() => expect(lineOf(u, "row with a good link")).toContain("❯"));
    // Nothing was fetched to show the list.
    expect(requests).toEqual([]);

    u.press("d");
    await until(() => expect(added()).toBeDefined());
    const [id, source, dir, , announce, isPrivate] = added()!;
    kept.push(String(id));
    expect(requests).toEqual(["/dl/good?key=s3cret"]);
    // Started from the kept file, in the configured folder, on its own
    // tracker only: the user's tracker and the public ones stay off it.
    expect((source as () => string)()).toBe(torrentMetaPath(String(id)));
    expect((await fs.readFile(torrentMetaPath(String(id)))).equals(TORRENT)).toBe(true);
    expect(dir).toBe(world.dir);
    expect(announce).toEqual([]);
    expect(isPrivate).toBe(true);
    // The view follows the add to Downloads, as it does for any other row.
    await until(() => expect(u.frame()).toContain("Added: row with a good link"));
    expect(u.frame()).toContain("▌ Downloads (1)");
    expect(u.frame()).not.toContain("s3cret");
  });

  it("leaves the view where it is when the user moved on before a slow file arrived", async () => {
    const u = await open([row("c", "row with a slow link", `${base}/dl/slow?key=s3cret`)]);
    await until(() => expect(lineOf(u, "row with a slow link")).toContain("❯"));
    u.press("d");
    await until(() => expect(release).not.toBeNull());
    // Off the list and into the sidebar while the file is still on its way.
    u.press("h");
    await until(() => expect(lineOf(u, "row with a slow link")).not.toContain("❯"));
    release!();
    await until(() => expect(added()).toBeDefined());
    kept.push(String(added()![0]));
    // Queued and said so, with the list still on screen.
    await until(() => expect(u.frame()).toContain("Added: row with a slow link"));
    expect(u.frame()).toContain("▌ All");
    expect(u.frame()).toContain("Results (1)");
    expect(u.frame()).toContain("Downloads (1)");
  });

  it("holds a notice set on the splash until the list is up", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    // A notice clears itself four seconds after it starts counting.
    const counting = (): number => timers.mock.calls.filter((c) => c[1] === 4000).length;
    const said = "config.json: 2 indexers skipped (torlnk search says why)";
    try {
      const u = await open(undefined, said, async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(counting()).toBe(0);
      });
      await until(() => expect(u.frame()).toContain(said));
      await until(() => expect(counting()).toBe(1));
    } finally {
      timers.mockRestore();
    }
  });

  it("says why a link failed without showing it, and leaves the list where it was", async () => {
    const u = await open();
    u.press("d");
    await until(() =>
      expect(u.frame()).toContain("Couldn't add row with a refused link: the torrent link returned 403"),
    );
    expect(requests).toEqual(["/dl/bad?key=s3cret"]);
    expect(world.adds).toEqual([]);
    expect(u.frame()).toContain("Results (2)");
    expect(u.frame()).not.toMatch(/s3cret|127\.0\.0\.1/);
  });

  it("copies nothing for a row with no magnet, and says so", async () => {
    const u = await open();
    u.press("y");
    await until(() => expect(u.frame()).toContain("No magnet link for row with a refused link"));
    expect(requests).toEqual([]);
  });

  it("downloads a marked batch to a folder, leaving out the row whose link failed", async () => {
    const u = await open();
    u.press(KEY.space);
    await until(() => expect(u.frame()).toContain("✓"));
    u.press("j");
    await until(() =>
      expect(u.frame().split("\n").find((l) => l.includes("row with a good link"))).toContain("❯"),
    );
    u.press(KEY.space);
    await until(() => expect(u.frame().split("✓").length).toBe(3));
    u.press("D");
    await until(() => expect(u.frame()).toContain("Download to"));
    u.press(KEY.enter);
    await until(() => expect(added()).toBeDefined());
    kept.push(String(added()![0]));
    expect(requests).toEqual(["/dl/bad?key=s3cret", "/dl/good?key=s3cret"]);
    expect(world.adds).toHaveLength(1);
    await until(() =>
      expect(u.frame()).toContain("Couldn't add row with a refused link: the torrent link returned 403"),
    );
  });
});
