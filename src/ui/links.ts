import { keepTorrent, torrentMetaExists } from "../download/persist";
import { readTorrentLink } from "../sources/torrentFile";
import { LINK_KEY } from "../sources/types";
import { cleanText, truncate } from "../util/format";
import type { DownloadInput } from "./store";

// A search row that attaches its .torrent file is added through that file
// (TorrentResult.link). This is where the TUI reads it: only when the row is
// asked for, one at a time, and once per address for as long as the file it
// kept is still there, because at the site every request can count as a
// download. Removing the torrent removes that file, so adding the row again
// reads it again and never falls back to a magnet.
//
// A row that names its torrent by info hash is held to it. The file is
// whatever the address answers with, and a row merged with another source's
// wears that source's name and tag (dedupe.ts), so a file that turns out to be
// some other torrent is refused before it is kept.
export interface LinkReader {
  // The input as the queue wants it: the torrent's real info hash and magnet,
  // its file already kept. An input with no link comes back as it is. Null
  // when the file could not be read.
  resolve(input: DownloadInput): Promise<DownloadInput | null>;
  // What to say about the links that failed, once nothing is still being read;
  // null until then, and when there is nothing to say. A batch is told once, at
  // its end, so a later "Added" never covers a failure. `doing` is what the
  // rows were wanted for.
  failures(doing?: string): string | null;
}

type Resolved = Pick<DownloadInput, "id" | "magnet" | "private">;

export function linkReader(
  read: typeof readTorrentLink = readTorrentLink,
  keep: typeof keepTorrent = keepTorrent,
  kept: (id: string) => boolean = torrentMetaExists,
): LinkReader {
  const known = new Map<string, Resolved>();
  const failed: string[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  let waiting = 0;

  return {
    resolve(input) {
      const { link, ...rest } = input;
      if (link === undefined) return Promise.resolve(input);
      waiting += 1;
      const claimed = rest.id.startsWith(LINK_KEY) ? null : rest.id.toLowerCase();
      const held = (id: string): void => {
        if (claimed !== null && id !== claimed) throw new Error("its torrent file is a different torrent");
      };
      const run = chain.then(async (): Promise<DownloadInput | null> => {
        try {
          let got = known.get(link);
          if (!got || !kept(got.id)) {
            const parsed = await read(link);
            held(parsed.infoHash);
            const saved = await keep(parsed);
            got = { id: saved.id, magnet: saved.magnet, ...(saved.private ? { private: true } : {}) };
            known.set(link, got);
          }
          held(got.id);
          return { ...rest, ...got };
        } catch (e) {
          // The reason is worded by readTorrentLink, which never quotes the
          // address: it can hold a key.
          const why = e instanceof Error ? e.message : String(e);
          failed.push(`${truncate(cleanText(input.name), 28)}: ${why}`);
          return null;
        } finally {
          waiting -= 1;
        }
      });
      chain = run;
      return run;
    },
    failures(doing = "add") {
      if (waiting > 0 || failed.length === 0) return null;
      const text =
        failed.length === 1
          ? `Couldn't ${doing} ${failed[0]}`
          : `Couldn't ${doing} ${failed.length} torrents. ${failed[0]}`;
      failed.length = 0;
      return text;
    },
  };
}
