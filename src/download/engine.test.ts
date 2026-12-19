import { EventEmitter } from "node:events";
import { describe, it, expect, vi, afterEach } from "vitest";
import type { InterfaceTable } from "../util/bind";
import type { AddHandlers } from "./engine";
import { uninstallBindShim } from "../util/bind";

const constructorCalls: Record<string, unknown>[] = [];
const clients: FakeClient[] = [];

let failConstruct = false;

class FakeClient extends EventEmitter {
  torrentPort = 6881;
  listening = false;
  destroyed = false;
  on(event: string, listener: (...args: unknown[]) => void): this {
    return super.on(event, listener);
  }
  added: string[] = [];
  // The options of every add, and the torrent each returned.
  addedOpts: unknown[] = [];
  torrents: EventEmitter[] = [];
  constructor(opts?: Record<string, unknown>) {
    super();
    if (failConstruct) throw new Error("no native module");
    constructorCalls.push(opts ?? {});
    clients.push(this);
  }
  add(source: string, opts?: unknown): EventEmitter {
    this.added.push(source);
    this.addedOpts.push(opts);
    const torrent = Object.assign(new EventEmitter(), { wires: [] as { type: string }[] });
    this.torrents.push(torrent);
    return torrent;
  }
  destroy(cb?: () => void): void {
    this.destroyed = true;
    cb?.();
  }
}

vi.mock("webtorrent", () => ({ default: FakeClient }));

afterEach(() => {
  constructorCalls.length = 0;
  clients.length = 0;
  failConstruct = false;
  uninstallBindShim();
  vi.useRealTimers();
  vi.resetModules();
});

describe("TorrentEngine macOS port-5350 fix (#22)", () => {
  it("passes natPmp:false on macOS so mDNSResponder's port 5350 is never bound", async () => {
    const { TorrentEngine } = await import("./engine");
    const original = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    try {
      const engine = new TorrentEngine();
      engine.add(
        "test-id",
        "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
        "/downloads",
        {},
      );
      engine.destroy();
    } finally {
      Object.defineProperty(process, "platform", { value: original });
    }
    expect(constructorCalls).toHaveLength(1);
    expect(constructorCalls[0]).toMatchObject({ natPmp: false });
  });

  it("does not disable natPmp on Linux (port 5350 is free)", async () => {
    const { TorrentEngine } = await import("./engine");
    const original = process.platform;
    Object.defineProperty(process, "platform", { value: "linux" });
    try {
      const engine = new TorrentEngine();
      engine.add(
        "test-id",
        "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
        "/downloads",
        {},
      );
      engine.destroy();
    } finally {
      Object.defineProperty(process, "platform", { value: original });
    }
    expect(constructorCalls).toHaveLength(1);
    expect(constructorCalls[0]).not.toHaveProperty("natPmp", false);
  });

  it("does not disable natPmp on Windows (port 5350 is free)", async () => {
    const { TorrentEngine } = await import("./engine");
    const original = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const engine = new TorrentEngine();
      engine.add(
        "test-id",
        "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
        "/downloads",
        {},
      );
      engine.destroy();
    } finally {
      Object.defineProperty(process, "platform", { value: original });
    }
    expect(constructorCalls).toHaveLength(1);
    expect(constructorCalls[0]).not.toHaveProperty("natPmp", false);
  });

  it("stats(id) ignores getter errors and returns safe defaults", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    const fakeTorrent = new EventEmitter();
    Object.defineProperty(fakeTorrent, "progress", {
      get() {
        throw new Error("Metadata not ready");
      },
    });
    Object.defineProperty(fakeTorrent, "length", {
      get() {
        throw new Error("Metadata not ready");
      },
    });
    // Inject fakeTorrent directly into private torrents map
    (engine as unknown as { torrents: Map<string, unknown> }).torrents.set("bad-id", fakeTorrent);

    const result = engine.stats("bad-id");
    expect(result).not.toBeNull();
    expect(result?.progress).toBe(0);
    expect(result?.total).toBe(0);
    engine.destroy();
  });
});

describe("TorrentEngine.filePaths", () => {
  it("lists a torrent's file paths, and nothing for an unknown id", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    const fakeTorrent = Object.assign(new EventEmitter(), {
      files: [{ path: "Course/1.mp4" }, { path: "Course/2.mp4" }],
    });
    (engine as unknown as { torrents: Map<string, unknown> }).torrents.set("course", fakeTorrent);

    expect(engine.filePaths("course")).toEqual(["Course/1.mp4", "Course/2.mp4"]);
    expect(engine.filePaths("missing")).toEqual([]);
    engine.destroy();
  });
});

describe("TorrentEngine uTP opt-out (TORLINK_NO_UTP)", () => {
  it("leaves uTP on by default, the way other BitTorrent clients ship it", async () => {
    const { TorrentEngine } = await import("./engine");
    const original = process.env.TORLINK_NO_UTP;
    delete process.env.TORLINK_NO_UTP;
    try {
      const engine = new TorrentEngine();
      engine.add(
        "test-id",
        "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
        "/downloads",
        {},
      );
      engine.destroy();
    } finally {
      if (original === undefined) delete process.env.TORLINK_NO_UTP;
      else process.env.TORLINK_NO_UTP = original;
    }
    expect(constructorCalls).toHaveLength(1);
    expect(constructorCalls[0]).not.toHaveProperty("utp", false);
  });

  it("passes utp:false when TORLINK_NO_UTP is set, so utp-native cannot exhaust sockets", async () => {
    const { TorrentEngine } = await import("./engine");
    const original = process.env.TORLINK_NO_UTP;
    process.env.TORLINK_NO_UTP = "1";
    try {
      const engine = new TorrentEngine();
      engine.add(
        "test-id",
        "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
        "/downloads",
        {},
      );
      engine.destroy();
    } finally {
      if (original === undefined) delete process.env.TORLINK_NO_UTP;
      else process.env.TORLINK_NO_UTP = original;
    }
    expect(constructorCalls).toHaveLength(1);
    expect(constructorCalls[0]).toMatchObject({ utp: false });
  });
});

describe("TorrentEngine ready handler", () => {
  it("calls onReady once webtorrent has checked the pieces on disk", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    const onReady = vi.fn();
    engine.add(
      "test-id",
      "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
      "/downloads",
      { onReady },
    );
    // The queue starts a restored seed's missing-file watch from this, so a
    // dropped listener would leave those seeds unwatched.
    const torrent = (engine as unknown as { torrents: Map<string, EventEmitter> }).torrents.get("test-id");
    expect(onReady).not.toHaveBeenCalled();
    torrent?.emit("ready");
    expect(onReady).toHaveBeenCalledTimes(1);
    engine.destroy();
  });
});

function table(entries: Record<string, string>): InterfaceTable {
  const t: InterfaceTable = {};
  for (const [name, address] of Object.entries(entries)) {
    t[name] = [{ address, netmask: "255.255.255.0", family: "IPv4", mac: "0", internal: false, cidr: `${address}/24` }];
  }
  return t;
}

const MAGNET = "magnet:?xt=urn:btih:0000000000000000000000000000000000000000";
const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};
const RESUME_SETTLE_MS = 3000;

describe("TorrentEngine fixed ports (#164)", () => {
  it("passes --peer-port and --dht-port through as torrentPort and dhtPort", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine({ peerPort: 51413, dhtPort: 6881 });
    engine.add("test-id", MAGNET, "/downloads", {});
    engine.destroy();
    expect(constructorCalls[0]).toMatchObject({ torrentPort: 51413, dhtPort: 6881 });
  });

  it("leaves the ports to webtorrent when none are given", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    engine.add("test-id", MAGNET, "/downloads", {});
    engine.destroy();
    expect(constructorCalls[0]).not.toHaveProperty("torrentPort");
    expect(constructorCalls[0]).not.toHaveProperty("dhtPort");
    expect(constructorCalls[0]).toMatchObject({ secure: 0 });
    expect(engine.networkStatus()).toMatchObject({ interface: null, address: null, online: true });
  });
});

describe("TorrentEngine client identity", () => {
  it("names itself to trackers and peers", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    engine.add("test-id", MAGNET, "/downloads", {});
    const { peerId, userAgent } = constructorCalls[0] as { peerId: Uint8Array; userAgent: string };
    expect(peerId).toHaveLength(20);
    expect(Buffer.from(peerId).toString()).toMatch(/^-TK\d{4}-[\w-]{12}$/);
    expect(userAgent).toMatch(/^torlink\//);

    const wire = { extendedHandshake: {} as Record<string, unknown> };
    clients[0]!.torrents[0]!.emit("wire", wire);
    expect(wire.extendedHandshake.v).toBe(userAgent);
    engine.destroy();
  });
});

describe("TorrentEngine bound to an interface (#164)", () => {
  it("turns off everything that would use another interface", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine({ interface: "wg0", interfaces: () => table({ wg0: "10.2.0.2" }) });
    engine.add("test-id", MAGNET, "/downloads", {});
    expect(constructorCalls[0]).toMatchObject({ secure: 0, lsd: false, natUpnp: false, natPmp: false, tracker: { wrtc: false } });
    engine.destroy();
  });

  it("registers without attaching while the interface is down, then attaches when it comes up", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    let current = table({ eth0: "192.168.1.2" });
    const seen: { online: boolean; address: string | null }[] = [];
    const engine = new TorrentEngine({
      interface: "wg0",
      interfaces: () => current,
      guardIntervalMs: 100,
      onNetwork: (s) => seen.push({ online: s.online, address: s.address }),
    });
    const onReady = vi.fn();
    engine.add("test-id", MAGNET, "/downloads", { onReady });
    expect(constructorCalls).toHaveLength(0);
    expect(engine.stats("test-id")).toBeNull();
    expect(engine.networkStatus()).toMatchObject({ interface: "wg0", online: false, address: null, known: ["eth0"] });

    current = table({ eth0: "192.168.1.2", wg0: "10.2.0.2" });
    await vi.advanceTimersByTimeAsync(100);
    // Up, but settling: nothing attached until the interface has held.
    expect(engine.networkStatus()).toMatchObject({ online: true, address: "10.2.0.2" });
    expect(constructorCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(RESUME_SETTLE_MS);
    expect(constructorCalls).toHaveLength(1);
    expect(clients[0]?.added).toEqual([MAGNET]);
    const torrent = (engine as unknown as { torrents: Map<string, EventEmitter> }).torrents.get("test-id");
    torrent?.emit("ready");
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([
      { online: false, address: null },
      { online: true, address: "10.2.0.2" },
    ]);
    engine.destroy();
  });

  it("tears the client down when the interface drops and re-attaches everything on its return, re-resolving the source", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    let current = table({ wg0: "10.2.0.2" });
    const engine = new TorrentEngine({ interface: "wg0", interfaces: () => current, guardIntervalMs: 100 });
    let meta = false;
    const onReady = vi.fn();
    engine.add("keep", () => (meta ? "/meta/keep.torrent" : MAGNET), "/downloads", { onReady });
    engine.add("drop", MAGNET, "/downloads", {});
    expect(clients[0]?.added).toEqual([MAGNET, MAGNET]);

    current = table({});
    await vi.advanceTimersByTimeAsync(100);
    expect(clients[0]?.destroyed).toBe(true);
    expect(engine.stats("keep")).toBeNull();
    expect(engine.networkStatus()).toMatchObject({ online: false, address: null });
    // Removed while down: must not come back.
    engine.remove("drop");
    // Added while down: must come up with the rest.
    engine.add("late", MAGNET, "/downloads", {});

    meta = true;
    current = table({ wg0: "10.2.0.9" });
    await vi.advanceTimersByTimeAsync(100 + RESUME_SETTLE_MS);
    expect(clients).toHaveLength(2);
    expect(clients[1]?.added).toEqual(["/meta/keep.torrent", MAGNET]);
    expect(engine.networkStatus()).toMatchObject({ online: true, address: "10.2.0.9" });
    const torrent = (engine as unknown as { torrents: Map<string, EventEmitter> }).torrents.get("keep");
    torrent?.emit("ready");
    expect(onReady).toHaveBeenCalledTimes(1);
    engine.destroy();
  });

  it("does not re-attach while the interface is still bouncing", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    let current = table({ wg0: "10.2.0.2" });
    const engine = new TorrentEngine({ interface: "wg0", interfaces: () => current, guardIntervalMs: 100 });
    engine.add("test-id", MAGNET, "/downloads", {});
    expect(clients).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      current = table({});
      await vi.advanceTimersByTimeAsync(100);
      current = table({ wg0: "10.2.0.2" });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(clients).toHaveLength(1);
    expect(engine.stats("test-id")).toBeNull();
    await vi.advanceTimersByTimeAsync(RESUME_SETTLE_MS);
    expect(clients).toHaveLength(2);
    expect(clients[1]?.added).toEqual([MAGNET]);
    engine.destroy();
  });

  it("surfaces a client error, drops a destroyed client, and recovers on reconfigure", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const seen: (string | undefined)[] = [];
    const engine = new TorrentEngine({ peerPort: 51413, onNetwork: (s) => seen.push(s.error) });
    engine.add("test-id", MAGNET, "/downloads", {});
    const client = clients[0]!;
    client.destroyed = true;
    client.emit("error", new Error("listen EADDRINUSE: address already in use :::51413"));
    expect(seen.at(-1)).toBe("listen EADDRINUSE: address already in use :::51413");
    expect(engine.networkStatus()).toMatchObject({ error: "listen EADDRINUSE: address already in use :::51413" });
    expect(engine.stats("test-id")).toBeNull();

    expect(engine.reconfigure({ peerPort: 51414 }).ok).toBe(true);
    await flush();
    expect(clients).toHaveLength(2);
    expect(clients[1]?.added).toEqual([MAGNET]);
    expect(engine.networkStatus()).not.toHaveProperty("error");
    engine.destroy();
  });

  it("reports the listen port once the client listens, and counts peers that dialed in", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const seen: (number | null)[] = [];
    const engine = new TorrentEngine({
      interface: "wg0",
      peerPort: 51413,
      interfaces: () => table({ wg0: "10.2.0.2" }),
      onNetwork: (s) => seen.push(s.peerPort),
    });
    engine.add("test-id", MAGNET, "/downloads", {});
    const client = clients[0]!;
    client.torrentPort = 51413;
    client.listening = true;
    client.emit("listening");
    expect(seen.at(-1)).toBe(51413);
    const torrent = (engine as unknown as { torrents: Map<string, { wires: { type: string }[] }> }).torrents.get("test-id")!;
    torrent.wires.push({ type: "tcpIncoming" }, { type: "utpOutgoing" }, { type: "utpIncoming" });
    expect(engine.networkStatus()).toMatchObject({ peerPort: 51413, incoming: 2 });
    engine.destroy();
  });
});

describe("TorrentEngine.reconfigure (#164)", () => {
  it("rebuilds the client on new ports without losing a torrent", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine({ peerPort: 51413 });
    engine.add("test-id", MAGNET, "/downloads", {});
    expect(constructorCalls[0]).toMatchObject({ torrentPort: 51413 });

    const result = engine.reconfigure({ peerPort: 51414, dhtPort: 6881 });
    expect(result.ok).toBe(true);
    await flush();
    expect(clients[0]?.destroyed).toBe(true);
    expect(constructorCalls).toHaveLength(2);
    expect(constructorCalls[1]).toMatchObject({ torrentPort: 51414, dhtPort: 6881 });
    expect(clients[1]?.added).toEqual([MAGNET]);
    engine.destroy();
  });

  it("binds and unbinds in place", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const { bindAddress } = await import("../util/bind");
    const engine = new TorrentEngine({ interfaces: () => table({ wg0: "10.2.0.2" }) });
    engine.add("test-id", MAGNET, "/downloads", {});
    expect(bindAddress()).toBeUndefined();

    expect(engine.reconfigure({ interface: "wg0" }).ok).toBe(true);
    await flush();
    expect(bindAddress()).toBe("10.2.0.2");
    expect(constructorCalls[1]).toMatchObject({ lsd: false, tracker: { wrtc: false } });
    expect(clients[1]?.added).toEqual([MAGNET]);

    expect(engine.reconfigure({ interface: null }).ok).toBe(true);
    await flush();
    expect(bindAddress()).toBeUndefined();
    // Local discovery is off bound or not; what only a bound client drops is back.
    expect(constructorCalls[2]).toMatchObject({ lsd: false });
    expect(constructorCalls[2]).not.toHaveProperty("tracker");
    expect(engine.networkStatus()).toMatchObject({ interface: null, online: true });
    engine.destroy();
  });

  it("refuses the DHT on the peer port", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine({ peerPort: 51413 });
    expect(engine.reconfigure({ dhtPort: 51413 })).toEqual({ ok: false, error: "dhtPort must differ from peerPort" });
    engine.destroy();
  });
});

describe("TorrentEngine private torrents", () => {
  it("tells webtorrent a torrent is private only when it is, and says so when the metadata does", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    engine.add("open", MAGNET, "/downloads", {}, ["udp://t.example:1/announce"]);
    const onMetadata = vi.fn();
    engine.add("closed", MAGNET, "/downloads", { onMetadata }, [], true);
    const client = clients[0]!;
    expect(client.addedOpts).toStrictEqual([
      { path: "/downloads", announce: ["udp://t.example:1/announce"] },
      { path: "/downloads", private: true },
    ]);

    Object.assign(client.torrents[1]!, { name: "Closed", length: 10, files: [{}], private: true });
    client.torrents[1]!.emit("metadata");
    expect(onMetadata).toHaveBeenCalledWith({
      name: "Closed",
      total: 10,
      files: 1,
      torrentFile: undefined,
      private: true,
    });
    engine.destroy();
  });

  it("keeps a private torrent private when it is attached again after the interface comes back", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    let current = table({});
    const engine = new TorrentEngine({ interface: "wg0", interfaces: () => current, guardIntervalMs: 100 });
    engine.add("closed", MAGNET, "/downloads", {}, [], true);
    expect(clients).toHaveLength(0);
    current = table({ wg0: "10.2.0.2" });
    await vi.advanceTimersByTimeAsync(100 + RESUME_SETTLE_MS);
    expect(clients.at(-1)!.addedOpts).toStrictEqual([{ path: "/downloads", private: true }]);
    engine.destroy();
  });
});

describe("TorrentEngine client construction failures (#164)", () => {
  it("still throws from add() on the caller's stack, and forgets the torrent", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    failConstruct = true;
    const onError = vi.fn();
    expect(() => engine.add("test-id", MAGNET, "/downloads", { onError })).toThrow("no native module");
    expect(onError).not.toHaveBeenCalled();
    failConstruct = false;
    expect(engine.reconfigure({ peerPort: 51413 }).ok).toBe(true);
    expect(constructorCalls).toHaveLength(0);
    engine.destroy();
  });

  it("reports it through onError when it happens on a reconnect, off any caller's stack", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    let current = table({});
    const engine = new TorrentEngine({ interface: "wg0", interfaces: () => current, guardIntervalMs: 100 });
    const onError = vi.fn();
    engine.add("test-id", MAGNET, "/downloads", { onError });
    failConstruct = true;
    current = table({ wg0: "10.2.0.2" });
    await vi.advanceTimersByTimeAsync(100 + RESUME_SETTLE_MS);
    expect(onError).toHaveBeenCalledWith("no native module");
    engine.destroy();
  });
});

describe("TorrentEngine and a torrent's tracker", () => {
  // A torrent as far as these tests need one: its tracker, and a destroy that
  // sends the library's own stop the way webtorrent does.
  const live = (torrent: EventEmitter, said: string[], over: Record<string, unknown> = {}): void => {
    const tracker = { stop: () => void said.push("stopped") };
    Object.assign(torrent, {
      received: 0,
      discovery: { tracker, complete: () => void said.push("completed") },
      destroy: (cb?: () => void) => {
        said.push("destroyed");
        tracker.stop();
        cb?.();
      },
      ...over,
    });
  };

  it("sends the stop itself, before the torrent is destroyed, and keeps the library's from following", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    engine.add("a", MAGNET, "/downloads", {});
    const said: string[] = [];
    live(clients[0]!.torrents[0]!, said);
    engine.remove("a");
    expect(said).toEqual(["stopped", "destroyed"]);
    engine.destroy();
  });

  it("reports a finish only for a torrent that took something from peers this start", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    engine.add("whole", MAGNET, "/downloads", {});
    engine.add("fetched", MAGNET, "/downloads", {});
    const said: string[] = [];
    const [whole, fetched] = clients[0]!.torrents as (EventEmitter & { discovery: { complete(): void } })[];
    live(whole!, said);
    live(fetched!, said, { received: 4096 });
    // webtorrent emits done, then announces the finish.
    whole!.emit("done");
    whole!.discovery.complete();
    expect(said).toEqual([]);
    fetched!.emit("done");
    fetched!.discovery.complete();
    expect(said).toEqual(["completed"]);
    engine.destroy();
  });

  it("passes on what a tracker told a private torrent, never the address it was told at", async () => {
    const { TorrentEngine, trackerReason } = await import("./engine");
    const engine = new TorrentEngine();
    const open = vi.fn();
    const closed = vi.fn();
    engine.add("open", MAGNET, "/downloads", { onTracker: open });
    engine.add("closed", MAGNET, "/downloads", { onTracker: closed }, [], true);
    const [first, second] = clients[0]!.torrents;
    const warnings = [
      "Non-200 response code 403 from http://t.example/s3cretpasskey/announce",
      "invalid action in HTTP request: /s3cretpasskey/announce?numwant=50&uploaded=0",
      "Your client is not on the whitelist",
      "Piece 3 failed verification",
    ];
    for (const text of warnings) {
      first!.emit("warning", new Error(text));
      second!.emit("warning", new Error(text));
    }
    second!.emit("trackerAnnounce");
    expect(open).not.toHaveBeenCalled();
    expect(closed.mock.calls.map((c) => c[0])).toEqual([
      "tracker returned 403",
      "invalid action in HTTP request",
      "Your client is not on the whitelist",
      null,
    ]);
    expect(trackerReason("http://t.example/s3cretpasskey/announce")).toBe("tracker refused");
    engine.destroy();
  });

  it("has quitting wait for the stop of a private torrent, and for nothing else", async () => {
    const { TorrentEngine, stopsInFlight } = await import("./engine");
    const open = new TorrentEngine();
    open.add("a", MAGNET, "/downloads", {});
    open.destroy();
    expect(stopsInFlight()).toBeNull();

    const closed = new TorrentEngine();
    closed.add("b", MAGNET, "/downloads", {}, [], true);
    const said: string[] = [];
    live(clients.at(-1)!.torrents[0]!, said);
    closed.destroy();
    expect(said).toEqual(["stopped"]);
    const wait = stopsInFlight();
    expect(wait).not.toBeNull();
    await wait;
  });
});

describe("TorrentEngine seed checks", () => {
  type Engine = import("./engine").TorrentEngine;
  const file = (id: string): string => `/meta/${id}.torrent`;
  // A seed, started from its stored .torrent as the queue starts one.
  const seed = (engine: Engine, id: string, times: number[] = [], handlers: AddHandlers = {}): void =>
    engine.add(id, file(id), "/downloads", handlers, undefined, undefined, times);

  it("checks one seed at a time, passing the turn on at a ready, an error and a remove", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    for (const id of ["a", "b", "c", "d"]) seed(engine, id);
    const client = clients[0]!;
    expect(client.added).toEqual([file("a")]);
    expect(engine.stats("b")).toBeNull();

    client.torrents[0]!.emit("ready");
    expect(client.added).toEqual([file("a"), file("b")]);
    // One that leaves while waiting gives up its place.
    engine.remove("c");
    client.torrents[1]!.emit("error", new Error("unreadable"));
    expect(client.added).toEqual([file("a"), file("b"), file("d")]);
    engine.remove("d");
    seed(engine, "e");
    expect(client.added.at(-1)).toBe(file("e"));
    engine.destroy();
  });

  it("keeps no download waiting, and no seed behind one that has only its magnet", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    seed(engine, "a");
    engine.add("download", file("download"), "/downloads", {});
    // Nothing of it is checked before the swarm sends its metadata, which may
    // be never: it takes its place in line, and the turn goes straight past it.
    engine.add("bare", MAGNET, "/downloads", {}, undefined, undefined, []);
    seed(engine, "b");
    expect(clients[0]!.added).toEqual([file("a"), file("download")]);
    clients[0]!.torrents[0]!.emit("ready");
    expect(clients[0]!.added).toEqual([file("a"), file("download"), MAGNET, file("b")]);
    engine.destroy();
  });

  it("lines the seeds up again on a rebuilt client", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    seed(engine, "a");
    seed(engine, "b");
    expect(engine.reconfigure({ peerPort: 51414 }).ok).toBe(true);
    await flush();
    expect(clients[1]!.added).toEqual([file("a")]);
    clients[1]!.torrents[0]!.emit("ready");
    expect(clients[1]!.added).toEqual([file("a"), file("b")]);
    engine.destroy();
  });

  it("hands webtorrent a seed's file times only when it has one for every file", async () => {
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    seed(engine, "known", [100, 200]);
    engine.remove("known");
    seed(engine, "unknown");
    engine.remove("unknown");
    seed(engine, "gap", [100, Number.NaN]);
    expect(clients[0]!.addedOpts).toEqual([
      { path: "/downloads", fileModtimes: [100, 200] },
      { path: "/downloads" },
      { path: "/downloads" },
    ]);
    engine.destroy();
  });

  it("reads a finished torrent's file times, reports them, and starts it with them from then on", async () => {
    vi.useFakeTimers();
    const { TorrentEngine } = await import("./engine");
    const engine = new TorrentEngine();
    const whole = vi.fn();
    const short = vi.fn();
    engine.add("whole", file("whole"), "/downloads", { onVerified: whole });
    engine.add("short", file("short"), "/downloads", { onVerified: short });
    const [first, second] = clients[0]!.torrents;
    const disk = (times: (number | undefined)[]): Record<string, unknown> => ({
      files: times.map(() => ({})),
      getFileModtimes: (cb: (err: null, times: (number | undefined)[]) => void) => cb(null, times),
    });
    Object.assign(first!, disk([100, 200]));
    // A file went missing between the finish and the look.
    Object.assign(second!, disk([100, undefined]));
    first!.emit("done");
    second!.emit("done");
    await flush();
    expect(whole).toHaveBeenCalledWith([100, 200]);
    expect(short).not.toHaveBeenCalled();

    // Both are seeds now: checked in turn, the first with its times.
    expect(engine.reconfigure({ peerPort: 51414 }).ok).toBe(true);
    await flush();
    expect(clients[1]!.added).toEqual([file("whole")]);
    expect(clients[1]!.addedOpts[0]).toEqual({ path: "/downloads", fileModtimes: [100, 200] });
    engine.destroy();
  });
});
