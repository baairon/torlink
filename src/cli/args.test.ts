import { describe, it, expect } from "vitest";
import { parseCliArgs } from "./args";

describe("parseCliArgs", () => {
  it.each([
    [],
    ["magnet:?xt=urn:btih:abc"],
    ["./course.torrent"],
    ["watch", "/srv/incoming", "--to", "/srv/downloads", "--daemon"],
    ["serve", "--port", "9161", "--daemon"],
  ])("allows --no-playlist before or after download arguments: %j", (...args) => {
    const expected = { ...parseCliArgs(args), playlist: false };
    expect(parseCliArgs(["--no-playlist", ...args])).toEqual(expected);
    expect(parseCliArgs([...args, "--no-playlist"])).toEqual(expected);
  });
  it("rejects --no-playlist for commands that do not create playlists", () => {
    expect(parseCliArgs(["files", "--no-playlist"]).kind).toBe("invalid");
    expect(parseCliArgs(["attach", "--no-playlist"]).kind).toBe("invalid");
    expect(parseCliArgs(["seed", "./course", "--no-playlist"]).kind).toBe("invalid");
  });
  it("defaults to run with no args", () => {
    expect(parseCliArgs([])).toEqual({ kind: "run" });
  });
  it("parses version and help flags", () => {
    expect(parseCliArgs(["--version"])).toEqual({ kind: "version" });
    expect(parseCliArgs(["-v"])).toEqual({ kind: "version" });
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["-h"])).toEqual({ kind: "help" });
  });
  it("launches a magnet", () => {
    expect(parseCliArgs(["magnet:?xt=urn:btih:abc"])).toEqual({
      kind: "run",
      initialMagnet: "magnet:?xt=urn:btih:abc",
    });
  });
  it("launches a .torrent file", () => {
    expect(parseCliArgs(["./Foo.torrent"])).toEqual({
      kind: "run",
      initialTorrent: "./Foo.torrent",
    });
  });
  it("launches a bare infohash as a magnet (DHT)", () => {
    const hash = "abcdef0123456789abcdef0123456789abcdef01";
    expect(parseCliArgs([hash])).toEqual({ kind: "run", initialMagnet: hash });
  });
  it("rejects unknown arguments", () => {
    expect(parseCliArgs(["--nope"])).toEqual({ kind: "invalid", arg: "--nope" });
  });
  it("rejects a non-hash bareword", () => {
    expect(parseCliArgs(["hello"])).toEqual({ kind: "invalid", arg: "hello" });
  });
  it("parses attach", () => {
    expect(parseCliArgs(["attach"])).toEqual({ kind: "attach" });
  });
  it("parses update, with and without --force", () => {
    expect(parseCliArgs(["update"])).toEqual({ kind: "update", force: false });
    expect(parseCliArgs(["update", "--force"])).toEqual({ kind: "update", force: true });
  });
  it("parses headless searches", () => {
    expect(parseCliArgs(["search", "ubuntu"])).toEqual({ kind: "search", query: "ubuntu" });
    expect(parseCliArgs(["search", "example", "movie", "--category", "movies"])).toEqual({
      kind: "search",
      query: "example movie",
      category: "movies",
    });
    expect(parseCliArgs(["search", "--category", "games", "ubuntu"])).toEqual({
      kind: "search",
      query: "ubuntu",
      category: "games",
    });
  });
  it("parses a headless search --timeout in the --seed-time grammar", () => {
    expect(parseCliArgs(["search", "ubuntu", "--timeout", "30s"])).toEqual({
      kind: "search",
      query: "ubuntu",
      timeoutMs: 30_000,
    });
    expect(parseCliArgs(["search", "ubuntu", "--timeout", "90"])).toEqual({
      kind: "search",
      query: "ubuntu",
      timeoutMs: 90_000,
    });
    expect(
      parseCliArgs(["search", "--timeout", "2m", "example", "movie", "--category", "movies"]),
    ).toEqual({
      kind: "search",
      query: "example movie",
      category: "movies",
      timeoutMs: 120_000,
    });
    expect(parseCliArgs(["search", "ubuntu"])).toHaveProperty("timeoutMs", undefined);
  });
  // 0 would mean "never give up" under the --seed-time reading, which is the
  // hang the flag exists to rule out.
  it("rejects a headless search --timeout that is not a positive duration", () => {
    expect(parseCliArgs(["search", "ubuntu", "--timeout", "soon"])).toEqual({
      kind: "invalid",
      arg: "search (invalid timeout 'soon')",
    });
    expect(parseCliArgs(["search", "ubuntu", "--timeout", "0"])).toEqual({
      kind: "invalid",
      arg: "search (invalid timeout '0')",
    });
    expect(parseCliArgs(["search", "ubuntu", "--timeout"])).toEqual({
      kind: "invalid",
      arg: "search (invalid --timeout)",
    });
  });
  it("rejects invalid headless searches", () => {
    expect(parseCliArgs(["search"])).toEqual({ kind: "invalid", arg: "search (missing query)" });
    expect(parseCliArgs(["search", "ubuntu", "--category", "books"])).toEqual({
      kind: "invalid",
      arg: "search (invalid category 'books')",
    });
    expect(parseCliArgs(["search", "ubuntu", "--limit", "10"])).toEqual({
      kind: "invalid",
      arg: "search (unknown --limit)",
    });
    expect(parseCliArgs(["search", "ubuntu", "--category"])).toEqual({
      kind: "invalid",
      arg: "search (invalid --category)",
    });
  });
  it("parses watch with a directory", () => {
    expect(parseCliArgs(["watch", "/srv/blackhole"])).toEqual({
      kind: "watch",
      dir: "/srv/blackhole",
      downloadDir: undefined,
      seedTimeMs: undefined,
      deleteFiles: false,
      daemon: false,
    });
  });
  it("parses watch with a --to download dir", () => {
    expect(parseCliArgs(["watch", "/srv/blackhole", "--to", "/mnt/media"])).toEqual({
      kind: "watch",
      dir: "/srv/blackhole",
      downloadDir: "/mnt/media",
      seedTimeMs: undefined,
      deleteFiles: false,
      daemon: false,
    });
    expect(parseCliArgs(["watch", "--dir", "/mnt/media", "/srv/blackhole"])).toEqual({
      kind: "watch",
      dir: "/srv/blackhole",
      downloadDir: "/mnt/media",
      seedTimeMs: undefined,
      deleteFiles: false,
      daemon: false,
    });
  });
  it("parses watch --seed-time, --delete-files, and --daemon", () => {
    expect(
      parseCliArgs(["watch", "/srv/bh", "--seed-time", "1h", "--delete-files", "--daemon"]),
    ).toEqual({
      kind: "watch",
      dir: "/srv/bh",
      downloadDir: undefined,
      seedTimeMs: 3_600_000,
      deleteFiles: true,
      daemon: true,
    });
  });
  it("ignores an unparseable --seed-time", () => {
    expect(parseCliArgs(["watch", "/srv/bh", "--seed-time", "soon"])).toEqual({
      kind: "watch",
      dir: "/srv/bh",
      downloadDir: undefined,
      seedTimeMs: undefined,
      deleteFiles: false,
      daemon: false,
    });
  });
  it("rejects watch with no directory", () => {
    expect(parseCliArgs(["watch"])).toEqual({
      kind: "invalid",
      arg: "watch (missing directory)",
    });
  });
  it("parses serve with defaults", () => {
    expect(parseCliArgs(["serve"])).toEqual({
      kind: "serve",
      port: undefined,
      host: undefined,
      token: undefined,
      downloadDir: undefined,
      seedTimeMs: undefined,
      deleteFiles: false,
      daemon: false,
    });
  });
  it("parses serve flags", () => {
    expect(
      parseCliArgs([
        "serve",
        "--port",
        "9999",
        "--host",
        "0.0.0.0",
        "--token",
        "s3cret",
        "--to",
        "/mnt/media",
        "--seed-time",
        "30m",
      ]),
    ).toEqual({
      kind: "serve",
      port: 9999,
      host: "0.0.0.0",
      token: "s3cret",
      downloadDir: "/mnt/media",
      seedTimeMs: 1_800_000,
      deleteFiles: false,
      daemon: false,
    });
  });
  it("ignores a bad --port", () => {
    expect(parseCliArgs(["serve", "--port", "abc"]).kind).toBe("serve");
    expect((parseCliArgs(["serve", "--port", "abc"]) as { port?: number }).port).toBeUndefined();
  });
  it("ignores a --port a socket could not listen on", () => {
    expect((parseCliArgs(["serve", "--port", "99999"]) as { port?: number }).port).toBeUndefined();
    expect((parseCliArgs(["files", "--port", "0"]) as { port?: number }).port).toBeUndefined();
    expect((parseCliArgs(["serve", "--port", "65535"]) as { port?: number }).port).toBe(65535);
  });
  it("parses files with defaults", () => {
    expect(parseCliArgs(["files"])).toEqual({
      kind: "files",
      port: undefined,
      host: undefined,
      token: undefined,
      dir: undefined,
      daemon: false,
    });
  });
  it("parses files flags", () => {
    expect(
      parseCliArgs([
        "files",
        "--port",
        "9160",
        "--host",
        "0.0.0.0",
        "--token",
        "s3cret",
        "--dir",
        "/mnt/media",
        "--daemon",
      ]),
    ).toEqual({
      kind: "files",
      port: 9160,
      host: "0.0.0.0",
      token: "s3cret",
      dir: "/mnt/media",
      daemon: true,
    });
  });
});

describe("seed", () => {
  it("takes the path, and the flags the other headless modes take", () => {
    expect(parseCliArgs(["seed", "./album"])).toEqual({
      kind: "seed",
      path: "./album",
      seedTimeMs: undefined,
      deleteFiles: false,
      daemon: false,
    });
    expect(parseCliArgs(["seed", "--seed-time", "2h", "--daemon", "./album"])).toEqual({
      kind: "seed",
      path: "./album",
      seedTimeMs: 2 * 60 * 60 * 1000,
      deleteFiles: false,
      daemon: true,
    });
  });

  // Without a path there is nothing to hash, and defaulting to the cwd would
  // make a bare `torlnk seed` start hashing a home directory.
  it("is invalid with no path", () => {
    expect(parseCliArgs(["seed"])).toEqual({ kind: "invalid", arg: "seed (missing path)" });
  });
});

describe("network flags (#164)", () => {
  it.each([
    [],
    ["magnet:?xt=urn:btih:abc"],
    ["watch", "/srv/incoming", "--to", "/srv/downloads", "--daemon"],
    ["serve", "--port", "9161", "--daemon"],
    ["seed", "./album", "--seed-time", "1h"],
  ])("accepts --interface / --peer-port / --dht-port before or after download arguments: %j", (...args) => {
    const expected = { ...parseCliArgs(args), network: { interface: "wg0", peerPort: 51413, dhtPort: 6881 } };
    const flags = ["--interface", "wg0", "--peer-port", "51413", "--dht-port", "6881"];
    expect(parseCliArgs([...flags, ...args])).toEqual(expected);
    expect(parseCliArgs([...args, ...flags])).toEqual(expected);
  });
  it("takes an IPv4 literal, or a Windows-style name with spaces", () => {
    expect(parseCliArgs(["--interface", "10.2.0.2"])).toEqual({ kind: "run", network: { interface: "10.2.0.2" } });
    expect(parseCliArgs(["serve", "--interface", "Proton VPN"])).toMatchObject({ kind: "serve", network: { interface: "Proton VPN" } });
  });
  it("lets a headless search bind its scraping, but not take ports", () => {
    expect(parseCliArgs(["search", "ubuntu", "--interface", "wg0"])).toEqual({
      kind: "search",
      query: "ubuntu",
      network: { interface: "wg0" },
    });
    expect(parseCliArgs(["search", "ubuntu", "--peer-port", "51413"]).kind).toBe("invalid");
  });
  it("rejects the flags on modes that open no peer sockets", () => {
    expect(parseCliArgs(["files", "--interface", "wg0"]).kind).toBe("invalid");
    expect(parseCliArgs(["attach", "--interface", "wg0"]).kind).toBe("invalid");
    expect(parseCliArgs(["update", "--peer-port", "51413"]).kind).toBe("invalid");
  });
  // Unlike --port, a bind flag that was silently dropped would run unbound, so
  // every bad value is an error.
  it("refuses a missing or unusable value instead of dropping it", () => {
    expect(parseCliArgs(["serve", "--interface"])).toEqual({ kind: "invalid", arg: "--interface (missing value)" });
    expect(parseCliArgs(["--interface", "--daemon", "serve"])).toEqual({ kind: "invalid", arg: "--interface (missing value)" });
    expect(parseCliArgs(["--interface", "fd00::2"])).toEqual({ kind: "invalid", arg: "--interface (IPv4 only: 'fd00::2')" });
    expect(parseCliArgs(["serve", "--peer-port", "abc"])).toEqual({ kind: "invalid", arg: "--peer-port (invalid port 'abc')" });
    expect(parseCliArgs(["serve", "--dht-port", "70000"])).toEqual({ kind: "invalid", arg: "--dht-port (invalid port '70000')" });
    expect(parseCliArgs(["serve", "--peer-port", "0"])).toEqual({ kind: "invalid", arg: "--peer-port (invalid port '0')" });
  });
  it("refuses the DHT on the peer port, where uTP already is", () => {
    expect(parseCliArgs(["serve", "--peer-port", "51413", "--dht-port", "51413"])).toEqual({
      kind: "invalid",
      arg: "--dht-port (must differ from --peer-port)",
    });
  });
  it("does not change a command that passed no network flag", () => {
    expect(parseCliArgs(["serve"])).not.toHaveProperty("network");
    expect(parseCliArgs(["search", "ubuntu"])).not.toHaveProperty("network");
  });
});
