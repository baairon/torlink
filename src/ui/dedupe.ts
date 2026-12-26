import { mergeMagnetTrackers } from "../sources/magnet";
import type { TorrentResult } from "../sources/types";

// The same torrent reaches the list from several sources at once, and only one
// row should survive. The healthiest row still wins — its seeder count is the
// one worth showing — but the rows it beats are folded into it instead of being
// dropped:
//
//   - their announce lists. EZTV hands back the torrent's own trackers,
//     while rows built by buildMagnet() carry only torlink's public
//     defaults, so keeping the higher-seeder row alone can trade a working
//     announce list for a generic one. Same loss #146 fixed for a .torrent
//     file's own trackers.
//   - numFiles and added, but only where the winner has none. A field the
//     winner never reported is a gap, not a decision.
//
//   - a .torrent link (TorrentResult.link). A row that attaches its file is
//     added through it whichever row wins: the file says whether the torrent
//     is private, and a magnet does not. The winner's magnet, or the other
//     row's when it has none, stays for copying.
//
// Everything else stays the winner's, including its magnet URI byte for byte.
function merge(a: TorrentResult, b: TorrentResult): TorrentResult {
  const [win, lost] = b.seeders > a.seeders ? [b, a] : [a, b];
  const link = win.link ?? lost.link;
  return {
    ...win,
    magnet: win.magnet ? mergeMagnetTrackers(win.magnet, [lost.magnet]) : lost.magnet,
    numFiles: win.numFiles ?? lost.numFiles,
    added: win.added ?? lost.added,
    description: win.description || lost.description,
    ...(link !== undefined ? { link } : {}),
  };
}

export function dedupeResults(list: TorrentResult[]): TorrentResult[] {
  const byHash = new Map<string, TorrentResult>();
  for (const r of list) {
    const existing = byHash.get(r.infoHash);
    byHash.set(r.infoHash, existing ? merge(existing, r) : r);
  }
  return [...byHash.values()];
}
