import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout, useStdin } from "ink";
import { promises as fs } from "node:fs";
import { loadConfig, saveConfig, type Config } from "../config/config";
import { normalizeDownloadDir } from "../config/folder";
import { DownloadQueue } from "../download/queue";
import { keepTorrent, loadQueue, loadSeeds } from "../download/persist";
import { loadHistory } from "../download/history";
import { reconcileQueue } from "../download/reconcile";
import {
  BOOT_SETTLE_MS,
  armBootMarker,
  disarmBootMarker,
  wasBootInterrupted,
} from "../download/bootguard";
import { logCrash } from "../util/crashlog";
import { parseInput } from "../sources/magnet";
import { magnetFromTorrentFile } from "../sources/torrentFile";
import { resolveTorrentPath } from "../sources/torrentPath";
import type { Inbox } from "../cli/handoff";
import { readClipboard, writeClipboard } from "../util/clipboard";
import { openFolder } from "../util/openFolder";
import { cleanText, formatBytes, truncate } from "../util/format";
import {
  StoreContext,
  type CaptureMode,
  type DownloadFocus,
  type DownloadInput,
  type Region,
  type ResultFocus,
  type Section,
  type SeedFocus,
  type Store,
  type View,
} from "./store";
import { linkReader } from "./links";
import { Logo } from "./components/Logo";
import { Sidebar, RAIL_WIDTH } from "./components/Sidebar";
import { Rule } from "./components/Rule";
import { Footer } from "./components/Footer";
import { HelpOverlay } from "./components/HelpOverlay";
import { Results } from "./components/Results";
import { Downloads } from "./components/Downloads";
import { Seeding } from "./components/Seeding";
import { Spinner } from "./components/Spinner";
import { TabTitle } from "./components/TabTitle";
import { Splash } from "./views/Splash";
import { FolderPrompt } from "./components/FolderPrompt";
import { TrackersPrompt } from "./components/TrackersPrompt";
import { footerHints } from "./keymap";
import { COLOR, ICON } from "./theme";
import { useMouseWheel } from "./hooks/useMouseWheel";
import { VERSION } from "../version";
import { fetchLatestVersion, isNewer } from "../update/version";

// The "download to" prompt's subject line: the name for one torrent, a count
// (and total size when known) for a marked batch.
function downloadSubject(inputs: DownloadInput[]): string {
  if (inputs.length === 1) {
    const only = inputs[0]!;
    return only.sizeBytes
      ? `${cleanText(only.name)}  ${ICON.dot}  ${formatBytes(only.sizeBytes)}`
      : cleanText(only.name);
  }
  const total = inputs.reduce((n, i) => n + (i.sizeBytes ?? 0), 0);
  return total > 0
    ? `${inputs.length} torrents  ${ICON.dot}  ${formatBytes(total)}`
    : `${inputs.length} torrents`;
}

export function App({
  initialMagnet,
  initialTorrent,
  inbox,
  playlist,
  startupNotice,
  onQuit,
}: {
  initialMagnet?: string;
  initialTorrent?: string;
  inbox?: Inbox | null;
  playlist?: boolean;
  // One line to show once the app is up: what startup had to leave out of
  // config.json.
  startupNotice?: string;
  onQuit?: () => void;
} = {}) {
  useMouseWheel();
  const { exit } = useApp();
  const { isRawModeSupported } = useStdin();
  const { stdout } = useStdout();

  const [size, setSize] = useState({
    rows: stdout?.rows ?? 24,
    cols: stdout?.columns ?? 80,
  });
  useEffect(() => {
    if (!stdout) return;
    let last = { rows: stdout.rows ?? 24, cols: stdout.columns ?? 80 };
    const onResize = (): void => {
      const next = { rows: stdout.rows ?? 24, cols: stdout.columns ?? 80 };
      if (next.rows === last.rows && next.cols === last.cols) return;
      if (next.rows < last.rows || next.cols < last.cols) {
        stdout.write("\x1b[2J\x1b[H");
      }
      last = next;
      setSize(next);
    };
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onResize);
    };
  }, [stdout]);
  const rows = size.rows;
  const cols = size.cols;

  const [queue, setQueue] = useState<DownloadQueue | null>(null);
  const [config, setConfigState] = useState<Config | null>(null);
  const [view, setView] = useState<View>("splash");
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<Section>("all");
  const [region, setRegion] = useState<Region>("content");
  const [captureMode, setCaptureMode] = useState<CaptureMode>("none");
  const [downloadFocus, setDownloadFocus] = useState<DownloadFocus | null>(null);
  const [seedFocus, setSeedFocus] = useState<SeedFocus | null>(null);
  const [resultFocus, setResultFocus] = useState<ResultFocus | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [editingFolder, setEditingFolder] = useState(false);
  const [editingTrackers, setEditingTrackers] = useState(false);
  // Results waiting on the "download to" prompt (D); null when the prompt is
  // closed. lastDownloadToDir pre-fills the next prompt so queueing a batch
  // into the same alternate folder only costs one typed path per session.
  const [pendingDownload, setPendingDownload] = useState<DownloadInput[] | null>(null);
  const onQueuedRef = useRef<(() => void) | undefined>(undefined);
  const [lastDownloadToDir, setLastDownloadToDir] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false);
  const booting = useRef(false);
  // Reads the .torrent of a row that attaches one, when the row is added.
  const links = useMemo(() => linkReader(), []);

  useEffect(() => {
    if (booting.current) return;
    booting.current = true;
    let alive = true;
    void (async () => {
      const cfg = await loadConfig();
      const q = new DownloadQueue({ playlist });
      q.setTrackers(cfg.trackers);
      // Crash-boot breaker: a marker left behind by the previous boot means it
      // died mid-restore, so this one restores everything paused with the
      // engine cold (safe mode) instead of walking into the same explosion.
      const safeBoot = wasBootInterrupted();
      armBootMarker();
      // One fail-safe around the whole restore, holding a single invariant: the
      // app always reaches a usable screen. Nothing below throws today (every
      // loader falls back to empty state and the engine calls are guarded), but
      // a future one that did would otherwise strand the boot on the loading
      // spinner, which is the worst failure this app has.
      try {
        q.restore(reconcileQueue(await loadQueue()), { safe: safeBoot });
        q.restoreHistory(await loadHistory());
        q.restoreSeeds(await loadSeeds(), { safe: safeBoot });
      } catch (e) {
        logCrash("boot-restore", e);
      }
      setTimeout(disarmBootMarker, BOOT_SETTLE_MS).unref();
      if (!alive) {
        q.suspend();
        return;
      }
      setConfigState(cfg);
      setQueue(q);
      if (safeBoot) {
        setRecovered(true);
        setNotice("Recovered from a crashed start · downloads paused");
      } else if (startupNotice) {
        setNotice(startupNotice);
      }
      const launch = initialMagnet
        ? parseInput(initialMagnet)
        : initialTorrent
          ? await magnetFromTorrentFile(resolveTorrentPath(initialTorrent) ?? initialTorrent)
          : null;
      if (launch) {
        await fs.mkdir(cfg.downloadDir, { recursive: true }).catch(() => {});
        q.add(await keepTorrent(launch), cfg.downloadDir);
        setView("browser");
        setSection("downloads");
        setRegion("content");
      }
    })();
    return () => {
      alive = false;
    };
  }, [initialMagnet, initialTorrent, playlist]);

  // Best-effort, once per launch, off the hot path: if a newer release exists,
  // surface a quiet banner. Any failure (offline, opt-out) just leaves it hidden.
  useEffect(() => {
    if (process.env.TORLINK_NO_UPDATE_CHECK) return;
    let alive = true;
    void (async () => {
      const latest = await fetchLatestVersion();
      if (alive && latest && isNewer(VERSION, latest)) setUpdateVersion(latest);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!queue) return;
    const onCompleted = (name: string): void =>
      setNotice(`${ICON.done} ${truncate(cleanText(name), 40)}`);
    queue.on("completed", onCompleted);
    return () => {
      queue.off("completed", onCompleted);
    };
  }, [queue]);

  useEffect(
    () => () => {
      queue?.suspend();
    },
    [queue],
  );

  const quitAll = useCallback(() => {
    // Flush all state synchronously up front so nothing is lost to the hard
    // exit; the unmount effect still runs suspend() for the engine teardown.
    queue?.persistSync();
    if (onQuit) onQuit();
    else exit();
  }, [queue, onQuit, exit]);

  const setConfig = useCallback(
    (c: Config) => {
      setConfigState(c);
      queue?.setTrackers(c.trackers);
      void saveConfig(c);
    },
    [queue],
  );

  const closeFolderPrompt = useCallback(() => {
    setEditingFolder(false);
  }, []);

  const closeTrackersPrompt = useCallback(() => {
    setEditingTrackers(false);
  }, []);

  const setTrackers = useCallback(
    (list: string[]) => {
      closeTrackersPrompt();
      if (!config) return;
      const same =
        list.length === config.trackers.length &&
        list.every((t, i) => t === config.trackers[i]);
      if (same) {
        setNotice("Trackers unchanged.");
        return;
      }
      setConfig({ ...config, trackers: list });
      setNotice(list.length === 0 ? "Cleared extra trackers." : `Saved ${list.length} tracker${list.length === 1 ? "" : "s"}.`);
    },
    [config, setConfig, closeTrackersPrompt],
  );

  const setDownloadDir = useCallback(
    (raw: string) => {
      closeFolderPrompt();
      const dir = normalizeDownloadDir(raw);
      if (!config || !dir || dir === config.downloadDir) {
        if (config && dir && dir === config.downloadDir) setNotice("Download folder unchanged.");
        return;
      }
      void (async () => {
        try {
          await fs.mkdir(dir, { recursive: true });
        } catch {
          setNotice(`Couldn't use folder: ${truncate(dir, 48)}`);
          return;
        }
        setConfig({ ...config, downloadDir: dir });
        setNotice(`Download folder: ${truncate(dir, 48)}`);
      })();
    },
    [config, setConfig, closeFolderPrompt],
  );

  // Where the user is. Reading a row's .torrent can take a while, and the view
  // follows the add only if they are still where they asked for it.
  const place = useRef({ at: "", typing: false });
  place.current = { at: `${view}/${section}/${region}`, typing: captureMode === "text" };

  const startDownload = useCallback(
    (input: DownloadInput) => {
      if (!config || !queue) return;
      const add = (ready: DownloadInput, follow = true): void => {
        void fs.mkdir(config.downloadDir, { recursive: true }).catch(() => {});
        queue.add(ready, config.downloadDir);
        setNotice(`Added: ${truncate(cleanText(ready.name), 40)}`);
        if (!follow) return;
        setSection("downloads");
        setRegion("content");
      };
      if (!input.link) {
        add(input);
        return;
      }
      // The row attaches its .torrent, so that is read first (links.ts). A
      // failure is said once every link asked for alongside it has been tried.
      setNotice(`Reading torrent file: ${truncate(cleanText(input.name), 40)}`);
      const { at } = place.current;
      void (async () => {
        const ready = await links.resolve(input);
        if (ready) add(ready, place.current.at === at && !place.current.typing);
        const failed = links.failures();
        if (failed) setNotice(failed);
      })();
    },
    [config, queue, links],
  );

  const requestDownloadTo = useCallback(
    (inputs: DownloadInput[], onQueued?: () => void) => {
      if (inputs.length === 0) return;
      onQueuedRef.current = onQueued;
      setPendingDownload(inputs);
    },
    [],
  );

  const closeDownloadToPrompt = useCallback(() => {
    onQueuedRef.current = undefined;
    setPendingDownload(null);
  }, []);

  const startDownloadTo = useCallback(
    (raw: string) => {
      const inputs = pendingDownload;
      const onQueued = onQueuedRef.current;
      onQueuedRef.current = undefined;
      setPendingDownload(null);
      const dir = normalizeDownloadDir(raw);
      if (!queue || !inputs || !dir) return;
      const { at } = place.current;
      // add() ignores the dir for anything already active, so don't claim a
      // folder that won't be used. Failed items fall through: a re-add with a
      // fresh dir is exactly how a bad-disk download gets redirected.
      const isNew = (input: DownloadInput): boolean => {
        const existing = queue.getItems().find((it) => it.id === input.id);
        return !existing || existing.status === "failed";
      };
      const alreadyQueued = (): void => {
        onQueued?.();
        setNotice(
          inputs.length === 1
            ? `Already in queue: ${truncate(cleanText(inputs[0]!.name), 40)}`
            : `Already in queue: all ${inputs.length} torrents`,
        );
      };
      const fresh = inputs.filter(isNew);
      if (fresh.length === 0) {
        alreadyQueued();
        return;
      }
      void (async () => {
        try {
          await fs.mkdir(dir, { recursive: true });
        } catch {
          setNotice(`Couldn't use folder: ${truncate(dir, 48)}`);
          return;
        }
        setLastDownloadToDir(dir);
        // Rows that attach a .torrent are read now that the folder is known to
        // work (links.ts). One that cannot be read is left out and said so, and
        // so is one whose file turns out to be a torrent already in the queue.
        const ready: DownloadInput[] = [];
        for (const input of fresh) {
          const resolved = await links.resolve(input);
          if (resolved && isNew(resolved)) ready.push(resolved);
        }
        const failed = links.failures();
        if (ready.length === 0) {
          if (failed) setNotice(failed);
          else alreadyQueued();
          return;
        }
        for (const input of ready) queue.add(input, dir);
        onQueued?.();
        setNotice(
          failed ??
            (ready.length === 1
              ? `Added: ${truncate(cleanText(ready[0]!.name), 28)} → ${truncate(dir, 36)}`
              : `Added ${ready.length} torrents → ${truncate(dir, 36)}`),
        );
        if (place.current.at !== at || place.current.typing) return;
        setSection("downloads");
        setRegion("content");
      })();
    },
    [queue, pendingDownload, links],
  );

  const copyMagnet = useCallback((input: { name: string; magnet: string }) => {
    // A row added through its .torrent file has no magnet to hand out, and the
    // file's address is not copied in its place: it can hold a key.
    if (!input.magnet) {
      setNotice(`No magnet link for ${truncate(cleanText(input.name), 32)}. Add it to get its torrent.`);
      return;
    }
    void (async () => {
      const ok = await writeClipboard(input.magnet);
      if (ok) {
        setNotice(`Copied magnet: ${truncate(cleanText(input.magnet), 60)}`);
        return;
      }
      setNotice(`Couldn't copy magnet for ${truncate(cleanText(input.name), 32)}.`);
    })();
  }, []);

  const openDownloadFolder = useCallback((dir: string) => {
    void (async () => {
      const ok = await openFolder(dir);
      if (ok) {
        setNotice(`Opened: ${truncate(dir, 48)}`);
        return;
      }
      setNotice(`Couldn't open folder: ${truncate(dir, 48)}`);
    })();
  }, []);

  const exportTorrent = useCallback(
    (input: { id: string; name: string }) => {
      if (!queue) return;
      void (async () => {
        const file = await queue.exportTorrentFile(input.id);
        if (file) {
          setNotice(`Exported torrent file: ${truncate(file, 48)}`);
          return;
        }
        setNotice(`No torrent file yet for ${truncate(cleanText(input.name), 32)}.`);
      })();
    },
    [queue],
  );

  const fetchAndExportTorrent = useCallback(
    (input: DownloadInput) => {
      if (!queue || !config) return;
      setNotice("Fetching torrent metadata…");
      void (async () => {
        // A row that attaches its .torrent has it read and kept here, and the
        // export below then finds it already on disk.
        const ready = await links.resolve(input);
        const file = ready && (await queue.fetchAndExportTorrent(ready, config.downloadDir));
        if (file) {
          setNotice(`Exported torrent file: ${truncate(file, 48)}`);
          return;
        }
        setNotice(
          links.failures("export") ??
            `Couldn't export torrent file for ${truncate(cleanText(input.name), 32)}.`,
        );
      })();
    },
    [queue, config, links],
  );

  // A .torrent dragged onto the terminal lands in the search field as a path.
  // Read it, keep it, queue the torrent it describes, and say so when it can't
  // be read rather than quietly searching for the path text.
  const startFromTorrentFile = useCallback(
    (file: string) => {
      setNotice(`Reading torrent file: ${truncate(file, 48)}`);
      void (async () => {
        const parsed = await magnetFromTorrentFile(file);
        if (!parsed) {
          setNotice(`Couldn't read a torrent from ${truncate(file, 48)}.`);
          return;
        }
        startDownload(await keepTorrent(parsed));
      })();
      setView("browser");
    },
    [startDownload],
  );

  const submitQuery = useCallback(
    (raw: string) => {
      const q = raw.trim();
      if (q) {
        const magnet = parseInput(q);
        if (magnet) {
          startDownload({
            id: magnet.infoHash,
            name: magnet.name,
            magnet: magnet.magnet,
          });
          setView("browser");
          return;
        }
        const file = resolveTorrentPath(q);
        if (file) {
          startFromTorrentFile(file);
          return;
        }
      }
      setQuery(q);
      setView("browser");
      if (section === "downloads") setSection("all");
      setRegion("content");
    },
    [section, startDownload, startFromTorrentFile],
  );

  const pasteFromClipboard = useCallback(async () => {
    const text = (await readClipboard()).trim();
    if (!text) {
      setNotice("Clipboard is empty.");
      return;
    }
    const found = text.match(/magnet:\?xt=urn:btih:[^\s"'<>]+/i)?.[0];
    const magnet = parseInput(found ?? text);
    if (magnet) {
      startDownload({ id: magnet.infoHash, name: magnet.name, magnet: magnet.magnet });
      setView("browser");
      return;
    }
    // Copying a file in a file manager puts its path on the clipboard, so paste
    // takes one too — same handling as a drag onto the search field.
    const file = resolveTorrentPath(text);
    if (file) {
      startFromTorrentFile(file);
      return;
    }
    setNotice("No magnet link on the clipboard.");
  }, [startDownload, startFromTorrentFile]);

  // A magnet or .torrent passed to a later `torlnk` launch lands here instead
  // of opening a second window (cli/handoff.ts), and is queued the way the
  // search field would queue it.
  useEffect(() => {
    if (!inbox || !queue || !config) return;
    return inbox.subscribe((msg) => {
      if ("torrent" in msg) {
        startFromTorrentFile(msg.torrent);
        return;
      }
      const magnet = parseInput(msg.magnet);
      if (!magnet) {
        setNotice("Couldn't read that magnet link.");
        return;
      }
      startDownload({ id: magnet.infoHash, name: magnet.name, magnet: magnet.magnet });
      setView("browser");
    });
  }, [inbox, queue, config, startDownload, startFromTorrentFile]);

  // The splash shows no notice, so one set there (what config.json's indexers
  // had wrong) keeps until the list is up.
  useEffect(() => {
    if (!notice || view === "splash") return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice, view]);

  const compact = rows < 18;
  const showTopRule = !compact;
  const showFooter = rows >= 12;
  const chrome =
    3 +
    (showTopRule ? 1 : 0) +
    (compact ? 0 : 1) +
    (showFooter ? 1 : 0);
  const bodyH = Math.max(6, rows - 1 - chrome);
  const listRows = Math.max(4, bodyH);
  const contentWidth = Math.max(24, cols - RAIL_WIDTH - 3);
  const ruleWidth = Math.max(10, cols - 2);

  const store: Store | null = useMemo(() => {
    if (!queue || !config) return null;
    return {
      config,
      setConfig,
      queue,
      view,
      setView,
      query,
      submitQuery,
      section,
      setSection,
      region: showHelp || editingFolder || editingTrackers || pendingDownload ? "help" : region,
      setRegion,
      captureMode,
      setCaptureMode,
      downloadFocus,
      setDownloadFocus,
      seedFocus,
      setSeedFocus,
      resultFocus,
      setResultFocus,
      startDownload,
      requestDownloadTo,
      copyMagnet,
      openDownloadFolder,
      exportTorrent,
      fetchAndExportTorrent,
      notice,
      setNotice,
      quitAll,
      listRows,
      compact,
      contentWidth,
      cols,
      rows,
    };
  }, [
    queue,
    config,
    view,
    query,
    submitQuery,
    section,
    region,
    showHelp,
    editingFolder,
    editingTrackers,
    pendingDownload,
    captureMode,
    downloadFocus,
    seedFocus,
    resultFocus,
    startDownload,
    requestDownloadTo,
    copyMagnet,
    openDownloadFolder,
    exportTorrent,
    fetchAndExportTorrent,
    notice,
    listRows,
    compact,
    contentWidth,
    cols,
    rows,
    setConfig,
    quitAll,
  ]);

  useInput(
    (input, key) => {
      if (key.ctrl && input === "c") {
        quitAll();
        return;
      }
      if (editingFolder || editingTrackers || pendingDownload) return; // the prompt owns input (its own esc + enter)
      if (captureMode === "text") return;
      if (showHelp) {
        setShowHelp(false);
        return;
      }
      if (input === "?") {
        setShowHelp(true);
        return;
      }
      if (input === "o") {
        setShowHelp(false);
        setEditingFolder(true);
        return;
      }
      if (input === "t") {
        setShowHelp(false);
        setEditingTrackers(true);
        return;
      }
      if (input === "m") {
        void pasteFromClipboard();
        return;
      }
      if (key.tab) {
        setRegion(region === "sidebar" ? "content" : "sidebar");
        return;
      }
      if (key.rightArrow || input === "l") {
        if (region === "sidebar") setRegion("content");
        return;
      }
      if (key.leftArrow || input === "h") {
        if (region === "content") setRegion("sidebar");
        return;
      }
      if (key.escape) {
        if (captureMode === "esc") return;
        if (region === "content") {
          setRegion("sidebar");
          return;
        }
        setView("splash");
        return;
      }
      if (input === "q") {
        quitAll();
        return;
      }
    },
    { isActive: isRawModeSupported && view === "browser" && !!store },
  );

  if (!store) {
    return (
      <Box height={rows} justifyContent="center" alignItems="center">
        <Spinner label="Starting torlink" />
      </Box>
    );
  }

  if (view === "splash") {
    return (
      <StoreContext.Provider value={store}>
        <TabTitle />
        <Splash updateVersion={updateVersion} recovered={recovered} />
      </StoreContext.Provider>
    );
  }

  return (
    <StoreContext.Provider value={store}>
      <TabTitle />
      <Box flexDirection="column" paddingX={1}>
        <Box justifyContent="space-between">
          {/* The wordmark never shrinks: without these constraints a long notice
              squeezes the logo box and wraps its own text through the art. */}
          <Box flexShrink={0}>
            <Logo />
          </Box>
          {notice ? (
            <Box flexShrink={1} minWidth={0} marginLeft={2}>
              <Text color={COLOR.good} wrap="truncate-end">
                {notice}
              </Text>
            </Box>
          ) : null}
        </Box>
        {showTopRule ? <Rule width={ruleWidth} /> : null}

        {showHelp ? (
          <Box marginTop={1}>
            <HelpOverlay />
          </Box>
        ) : null}

        {editingFolder ? (
          <Box marginTop={1}>
            <FolderPrompt
              width={Math.max(24, Math.min(cols - 4, 62))}
              value={store.config.downloadDir}
              onSubmit={setDownloadDir}
              onCancel={closeFolderPrompt}
            />
          </Box>
        ) : null}

        {editingTrackers ? (
          <Box marginTop={1}>
            <TrackersPrompt
              width={Math.max(24, Math.min(cols - 4, 78))}
              value={store.config.trackers}
              onSubmit={setTrackers}
              onCancel={closeTrackersPrompt}
            />
          </Box>
        ) : null}

        {pendingDownload ? (
          <Box marginTop={1}>
            <FolderPrompt
              title="download to"
              width={Math.max(24, Math.min(cols - 4, 62))}
              subject={downloadSubject(pendingDownload)}
              submitLabel="download"
              value={lastDownloadToDir ?? store.config.downloadDir}
              onSubmit={startDownloadTo}
              onCancel={closeDownloadToPrompt}
            />
          </Box>
        ) : null}

        <Box
          height={bodyH}
          marginTop={compact ? 0 : 1}
          display={showHelp || editingFolder || editingTrackers || pendingDownload ? "none" : "flex"}
          overflow="hidden"
        >
          <Sidebar />
          <Box flexGrow={1} flexDirection="column">
            {section === "downloads" ? (
              <Downloads />
            ) : section === "seeding" ? (
              <Seeding />
            ) : (
              <Results />
            )}
          </Box>
        </Box>

        {showFooter ? (
          <Box display={showHelp || editingFolder || editingTrackers || pendingDownload ? "none" : "flex"}>
            <Footer hints={footerHints(region, section, downloadFocus, seedFocus, resultFocus)} />
          </Box>
        ) : null}
      </Box>
    </StoreContext.Provider>
  );
}
