import path from "node:path";
import { render } from "ink";
import { parseCliArgs } from "./cli/args";
import { HELP_TEXT, helpText } from "./cli/help";
import { claim, type Handoff } from "./cli/handoff";
import { resolveTorrentPath } from "./sources/torrentPath";
import { applyIndexers } from "./config/indexers";
import { daemonize } from "./daemon/daemonize";
import { runAttach } from "./daemon/attach";
import { containUnhandledRejections, logCrash } from "./util/crashlog";
import { armInterface, exportNetworkEnv } from "./download/network";
import { stopsInFlight } from "./download/engine";
import { bindAddress, interfaceNames } from "./util/bind";
import { VERSION } from "./version";
import { App } from "./ui/App";

const cmd = parseCliArgs(process.argv.slice(2));

if (cmd.kind === "help") {
  console.log(helpText(cmd.topic));
  process.exit(0);
}

if (cmd.kind === "version") {
  console.log(`torlink v${VERSION}`);
  process.exit(0);
}

if (cmd.kind === "invalid") {
  console.error(`error: unknown argument '${cmd.arg}'\n`);
  console.error(HELP_TEXT);
  process.exit(1);
}

// --interface / --peer-port / --dht-port ride on the environment from here,
// the way TORLINK_NO_UTP does: the TUI's own boot, a --daemon child and the
// search command all read it there, and a restart after `torlnk update`
// replays argv, so the flags survive where the environment would not. The
// bind is armed now, before any mode can open a socket (#164).
if ("network" in cmd && cmd.network) exportNetworkEnv(cmd.network);
if (process.env.TORLINK_INTERFACE) armInterface(process.env.TORLINK_INTERFACE);

// An unhandled promise rejection must never take the whole app down: webtorrent
// can produce one from inside its own async internals where no caller's
// try/catch or error event can reach (see util/crashlog.ts). Contained and
// logged for every mode; headless runs also echo one line to their log.
containUnhandledRejections({
  echo:
    cmd.kind === "update" ||
    cmd.kind === "search" ||
    cmd.kind === "watch" ||
    cmd.kind === "seed" ||
    cmd.kind === "serve" ||
    cmd.kind === "files",
});

// Run/reattach the TUI inside a persistent tmux session (execs tmux, then exits).
if (cmd.kind === "attach") {
  runAttach();
}

// Headless subcommands: run the download queue with no terminal UI (for
// seedboxes and servers). Kept above the alt-screen setup below — these paths
// never touch the TUI. Each is dynamically imported so a plain `torlnk` launch
// pays nothing for them.
//
// Every long-running mode resolves from its SIGINT/SIGTERM handler once the
// synchronous state flush (queue.suspend) is done, and the CLI exits right
// there. It must never wait for the event loop to drain: that would mean
// waiting on webtorrent's teardown, which a single peer connection it has lost
// track of keeps from ever finishing, and the process then outlives its
// supervisor's stop forever (#207). State is already on disk, and the OS
// reclaims the sockets, the same bargain engine.destroy() and the TUI's
// forceExit make.
//
// The one thing it does wait for is the stop of a private torrent reaching its
// tracker, and that wait has its own short limit (stopsInFlight).
function failHeadless(err: unknown): never {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

async function leave(): Promise<never> {
  await stopsInFlight();
  process.exit(0);
}

if (cmd.kind === "update") {
  void import("./update/run").then(({ runUpdate }) => runUpdate({ force: cmd.force }).catch(failHeadless));
} else if (cmd.kind === "watch") {
  if (cmd.daemon) daemonize("watch"); // parent exits here; the detached child continues
  const { dir, downloadDir, seedTimeMs, deleteFiles, playlist } = cmd;
  void import("./daemon/watch")
    .then(({ runWatch }) => runWatch(dir, downloadDir, { seedTimeMs, deleteFiles, playlist }))
    .then(leave)
    .catch(failHeadless);
} else if (cmd.kind === "seed") {
  if (cmd.daemon) daemonize("seed");
  const { path: target, seedTimeMs, deleteFiles } = cmd;
  void import("./daemon/seed")
    .then(({ runSeed }) => runSeed(target, { seedTimeMs, deleteFiles }))
    .then(leave)
    .catch(failHeadless);
} else if (cmd.kind === "serve") {
  if (cmd.daemon) daemonize("serve");
  const options = {
    port: cmd.port,
    host: cmd.host,
    token: cmd.token ?? process.env.TORLINK_API_TOKEN,
    downloadDir: cmd.downloadDir,
    playlist: cmd.playlist,
    seedTimeMs: cmd.seedTimeMs,
    deleteFiles: cmd.deleteFiles,
  };
  void import("./daemon/serve")
    .then(({ runServe }) => runServe(options))
    .then(leave)
    .catch(failHeadless);
} else if (cmd.kind === "files") {
  if (cmd.daemon) daemonize("files");
  const options = {
    port: cmd.port,
    host: cmd.host,
    token: cmd.token ?? process.env.TORLINK_FILES_TOKEN,
    dir: cmd.dir,
  };
  void import("./daemon/files")
    .then(({ runFiles }) => runFiles(options))
    .then(() => process.exit(0))
    .catch(failHeadless);
} else if (cmd.kind === "search") {
  // A bound search with its interface down would only report every source as
  // unreachable; say why instead.
  const iface = process.env.TORLINK_INTERFACE;
  if (iface && bindAddress() === null) {
    failHeadless(new Error(`interface ${iface} is down (interfaces: ${interfaceNames().join(", ")})`));
  }
  // One JSON document on stdout, then exit: the shape a script can pipe into
  // jq. Exit 1 only when every source failed, so an empty-but-healthy search
  // is still a success.
  void applyIndexers()
    .then((problems) => {
      // On stderr, so stdout stays the one JSON document.
      for (const problem of problems) console.error(`torlnk: config.json: ${problem}`);
      return import("./cli/search");
    })
    .then(({ runSearch }) =>
      runSearch({ query: cmd.query, category: cmd.category, timeoutMs: cmd.timeoutMs }),
    )
    .then(({ document, exitCode }) => {
      // Leave once the document is flushed instead of when the event loop
      // empties. A source cut off at the deadline leaves work behind that
      // nothing can cancel (a connect or a DNS lookup still in flight), and
      // the caller's pipe would stay open until that gave up on its own.
      process.stdout.write(`${JSON.stringify(document)}\n`, () => process.exit(exitCode));
    })
    .catch(failHeadless);
} else {

// A magnet or .torrent given while torlink is already open goes to that
// window (#216); only a launch nobody took becomes a TUI of its own. The
// path is made absolute here because the other window has its own cwd.
const launch: Handoff | undefined = cmd.initialMagnet
  ? { magnet: cmd.initialMagnet }
  : cmd.initialTorrent
    ? { torrent: path.resolve(resolveTorrentPath(cmd.initialTorrent) ?? cmd.initialTorrent) }
    : undefined;
const inbox = await claim(launch);
if (inbox === "sent") {
  console.log("Sent to the running torlink.");
  process.exit(0);
}

// The user's own indexers join the built-in sources before the first search.
// What could not be used gets one line on screen; torlnk search prints each
// reason.
const indexerProblems = await applyIndexers();
const startupNotice =
  indexerProblems.length > 1
    ? `config.json: ${indexerProblems.length} indexers skipped (torlnk search says why)`
    : indexerProblems[0] && `config.json: ${indexerProblems[0]}`;

// Enter the alt-screen and hide the hardware cursor: the TUI draws its own
// cursor (the search field block, list pointers), so the terminal's should
// stay hidden. restoreTerminal shows it again on exit.
process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[22;0t\x1b]0;torlink\x07");
if (process.platform === "win32") process.title = "torlink";

let restored = false;
function restoreTerminal(): void {
  if (restored) return;
  restored = true;
  process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[23;0t\x1b[?1049l");
}

let exiting = false;
function forceExit(code = 0): void {
  // Re-entry (e.g. ctrl-c after q): never get stuck, just leave now.
  if (exiting) {
    restoreTerminal();
    process.exit(code);
  }
  exiting = true;
  // State is already flushed (quitAll -> persistSync, and the unmount effect
  // runs suspend()), so we never wait on webtorrent releasing its sockets; the
  // OS reclaims them. Unmount first to restore raw mode, then our own terminal
  // sequences, then go.
  try {
    app?.unmount();
  } catch {}
  restoreTerminal();
  // That unmount took the engine down. If a private torrent was live, its stop
  // is still on its way to the tracker with what it uploaded, and it gets its
  // moment (stopsInFlight). A second ctrl-c leaves at once, above.
  const stops = stopsInFlight();
  if (stops) {
    void stops.then(() => process.exit(code));
    return;
  }
  process.exit(code);
}

const app = render(
  <App
    initialMagnet={cmd.initialMagnet}
    initialTorrent={cmd.initialTorrent}
    inbox={inbox}
    playlist={cmd.playlist}
    startupNotice={startupNotice}
    onQuit={() => forceExit(0)}
  />,
  { exitOnCtrlC: false },
);

app
  .waitUntilExit()
  .then(() => forceExit(0))
  .catch((err) => {
    restoreTerminal();
    console.error(err);
    process.exit(1);
  });

process.on("SIGINT", () => forceExit(0));
process.on("SIGTERM", () => forceExit(0));
process.on("exit", restoreTerminal);

process.on("uncaughtException", (err) => {
  logCrash("uncaughtException", err);
  restoreTerminal();
  console.error(err);
  process.exit(1);
});

}
