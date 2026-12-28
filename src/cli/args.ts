import { isIPv6 } from "node:net";
import { isInfoHash } from "../sources/magnet";
import { parseDuration } from "../util/duration";
import { validPort, type NetworkOptions } from "../download/network";
import { isHelpTopic, type HelpTopic } from "./help";

export type SearchCategory = "games" | "movies" | "tv" | "anime";

export type CliCommand =
  | { kind: "version" }
  | { kind: "help"; topic?: HelpTopic }
  | {
      kind: "run";
      initialMagnet?: string;
      initialTorrent?: string;
      playlist?: boolean;
      network?: NetworkOptions;
    }
  | {
      kind: "watch";
      playlist?: boolean;
      network?: NetworkOptions;
      dir: string;
      downloadDir?: string;
      seedTimeMs?: number;
      deleteFiles?: boolean;
      daemon?: boolean;
    }
  | {
      kind: "serve";
      playlist?: boolean;
      network?: NetworkOptions;
      port?: number;
      host?: string;
      token?: string;
      downloadDir?: string;
      seedTimeMs?: number;
      deleteFiles?: boolean;
      daemon?: boolean;
    }
  | {
      kind: "seed";
      path: string;
      network?: NetworkOptions;
      seedTimeMs?: number;
      deleteFiles?: boolean;
      daemon?: boolean;
    }
  | { kind: "files"; port?: number; host?: string; token?: string; dir?: string; daemon?: boolean }
  | { kind: "attach" }
  | { kind: "update"; force?: boolean }
  | {
      kind: "search";
      query: string;
      category?: SearchCategory;
      timeoutMs?: number;
      network?: NetworkOptions;
    }
  | { kind: "invalid"; arg: string };

// Valueless boolean flags for the headless subcommands (everything else is a
// `--flag value` pair).
const BOOL_FLAGS = new Set(["delete-files", "daemon"]);

function splitBooleans(args: string[]): { bools: Set<string>; rest: string[] } {
  const bools = new Set<string>();
  const rest: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("--") && BOOL_FLAGS.has(arg.slice(2))) bools.add(arg.slice(2));
    else rest.push(arg);
  }
  return { bools, rest };
}

// Minimal `--flag value` reader for the headless subcommands. Unknown tokens are
// left in `rest` so the caller can decide what to do with them.
function readFlags(args: string[]): { flags: Record<string, string>; rest: string[] } {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith("--") && i + 1 < args.length) {
      flags[arg.slice(2)] = args[++i]!;
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

function parsePort(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  // validPort, like the network flags: server.listen() throws on anything
  // outside 1-65535 instead of reporting it, so a typo must not get that far.
  return validPort(n) ? n : undefined;
}

function seedTimeFrom(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  return parseDuration(raw) ?? undefined;
}

export function parseCliArgs(argv: string[]): CliCommand {
  const taken = takeNetworkFlags(argv);
  if (taken.error !== undefined) return { kind: "invalid", arg: taken.error };
  return withNetwork(withPlaylist(taken.rest), taken.network);
}

function withPlaylist(argv: string[]): CliCommand {
  const noPlaylist = argv.includes("--no-playlist");
  const cmd = parseCommand(argv.filter((arg) => arg !== "--no-playlist"));
  if (!noPlaylist || cmd.kind === "invalid" || cmd.kind === "help" || cmd.kind === "version") return cmd;
  if (cmd.kind === "run" || cmd.kind === "watch" || cmd.kind === "serve") {
    return { ...cmd, playlist: false };
  }
  return { kind: "invalid", arg: "--no-playlist (use with the TUI, watch, or serve)" };
}

// Global `--flag value` pairs, taken out before the command is read so the
// per-command readers never see them. Strict on purpose, unlike parsePort: a
// kill-switch flag that was silently dropped would run unbound.
const NETWORK_FLAGS: Record<string, keyof NetworkOptions> = {
  "--interface": "interface",
  "--peer-port": "peerPort",
  "--dht-port": "dhtPort",
};

function takeNetworkFlags(argv: string[]): { rest: string[]; network?: NetworkOptions; error?: string } {
  const rest: string[] = [];
  const network: NetworkOptions = {};
  let any = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const key = NETWORK_FLAGS[arg];
    if (!key) {
      rest.push(arg);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--") || !value.trim()) {
      return { rest, error: `${arg} (missing value)` };
    }
    i++;
    if (key === "interface") {
      if (isIPv6(value.trim())) return { rest, error: `${arg} (IPv4 only: '${value}')` };
      network.interface = value.trim();
    } else {
      const n = Number(value);
      if (!validPort(n)) return { rest, error: `${arg} (invalid port '${value}')` };
      network[key] = n;
    }
    any = true;
  }
  if (network.peerPort !== undefined && network.peerPort === network.dhtPort) {
    return { rest, error: "--dht-port (must differ from --peer-port)" };
  }
  return any ? { rest, network } : { rest };
}

function withNetwork(cmd: CliCommand, network?: NetworkOptions): CliCommand {
  if (!network) return cmd;
  switch (cmd.kind) {
    case "run":
    case "watch":
    case "serve":
    case "seed":
      return { ...cmd, network };
    case "search":
      if (network.peerPort !== undefined || network.dhtPort !== undefined) {
        return { kind: "invalid", arg: "--peer-port / --dht-port (use with the TUI, watch, serve, or seed)" };
      }
      return { ...cmd, network };
    case "invalid":
    case "help":
    case "version":
      return cmd;
    default:
      return { kind: "invalid", arg: "--interface (use with the TUI, watch, serve, seed, or search)" };
  }
}

function parseCommand(argv: string[]): CliCommand {
  const args = argv.filter((a) => a.trim() !== "");
  if (args.length === 0) return { kind: "run" };
  const a = args[0]!;
  if (a === "--version" || a === "-v") return { kind: "version" };
  if (a === "help") {
    const topic = args[1];
    if (topic === undefined) return { kind: "help" };
    return isHelpTopic(topic)
      ? { kind: "help", topic }
      : { kind: "invalid", arg: `help (no topic '${topic}')` };
  }
  // Asking a command for help opens its page. Left to the readers below,
  // serve and files ignored --help and ran anyway, and watch and seed took
  // it for the folder to watch or the path to seed.
  if (args.includes("--help") || args.includes("-h")) {
    return isHelpTopic(a) ? { kind: "help", topic: a } : { kind: "help" };
  }
  if (a === "attach") return { kind: "attach" };
  if (a === "update") return { kind: "update", force: args.slice(1).includes("--force") };
  if (a === "search") {
    const { flags, rest } = readFlags(args.slice(1));
    const unknownFlag = Object.keys(flags).find(
      (flag) => flag !== "category" && flag !== "timeout",
    );
    const danglingFlag = rest.find((arg) => arg.startsWith("--"));
    if (unknownFlag) return { kind: "invalid", arg: `search (unknown --${unknownFlag})` };
    if (danglingFlag) return { kind: "invalid", arg: `search (invalid ${danglingFlag})` };

    const query = rest.join(" ").trim();
    if (!query) return { kind: "invalid", arg: "search (missing query)" };

    // Unlike --seed-time, 0 is refused rather than read as "no limit": a
    // caller passing down what is left of its own budget should get an error
    // when that reaches zero, not a search that never gives up.
    const timeoutMs = flags.timeout === undefined ? undefined : parseDuration(flags.timeout);
    if (timeoutMs === null || timeoutMs === 0) {
      return { kind: "invalid", arg: `search (invalid timeout '${flags.timeout}')` };
    }

    const category = flags.category;
    if (category === undefined) return { kind: "search", query, timeoutMs };
    if (
      category === "games" ||
      category === "movies" ||
      category === "tv" ||
      category === "anime"
    ) {
      return { kind: "search", query, category, timeoutMs };
    }
    return { kind: "invalid", arg: `search (invalid category '${category}')` };
  }
  if (a === "watch") {
    const { bools, rest: r0 } = splitBooleans(args.slice(1));
    const { flags, rest } = readFlags(r0);
    const dir = rest[0];
    if (!dir) return { kind: "invalid", arg: "watch (missing directory)" };
    return {
      kind: "watch",
      dir,
      downloadDir: flags.to ?? flags.dir,
      seedTimeMs: seedTimeFrom(flags["seed-time"]),
      deleteFiles: bools.has("delete-files"),
      daemon: bools.has("daemon"),
    };
  }
  if (a === "serve") {
    const { bools, rest: r0 } = splitBooleans(args.slice(1));
    const { flags } = readFlags(r0);
    return {
      kind: "serve",
      port: parsePort(flags.port),
      host: flags.host,
      token: flags.token,
      downloadDir: flags.to ?? flags.dir,
      seedTimeMs: seedTimeFrom(flags["seed-time"]),
      deleteFiles: bools.has("delete-files"),
      daemon: bools.has("daemon"),
    };
  }
  if (a === "seed") {
    const { bools, rest: r0 } = splitBooleans(args.slice(1));
    const { flags, rest } = readFlags(r0);
    const target = rest[0];
    if (!target) return { kind: "invalid", arg: "seed (missing path)" };
    return {
      kind: "seed",
      path: target,
      seedTimeMs: seedTimeFrom(flags["seed-time"]),
      deleteFiles: bools.has("delete-files"),
      daemon: bools.has("daemon"),
    };
  }
  if (a === "files") {
    const { bools, rest: r0 } = splitBooleans(args.slice(1));
    const { flags } = readFlags(r0);
    return {
      kind: "files",
      port: parsePort(flags.port),
      host: flags.host,
      token: flags.token,
      dir: flags.dir,
      daemon: bools.has("daemon"),
    };
  }
  if (/^magnet:\?/i.test(a)) return { kind: "run", initialMagnet: a };
  if (isInfoHash(a)) return { kind: "run", initialMagnet: a };
  if (/\.torrent$/i.test(a)) return { kind: "run", initialTorrent: a };
  return { kind: "invalid", arg: a };
}
