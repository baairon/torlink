import { createHash } from "node:crypto";
import { fetchResilient, HttpError, readCapped, USER_AGENT } from "../util/net";
import { decodeText } from "../util/decode";
import {
  LINK_KEY,
  type SearchOptions,
  type Source,
  type SourceId,
  type TorrentResult,
} from "./types";

// NNMClub (nnmclub.to, with nnm-club.me as its mirror) is a general Russian
// index whose tracker search answers anonymous requests: POSTing to
// /forum/tracker.php returns rows with titles, sizes, real swarm counts and
// dates, and each row's own .torrent download link. The search carries the
// site's free-torrents filter (sds=4), so every row it returns is one whose
// file a guest may actually fetch; torlink never signs in anywhere.
//
// Like The Pirate Bay and RuTor, NNMClub is split by sidebar group: the
// Movies source searches the site's film forums and tags its rows
// "nnmclub-movies", the TV source does the same with its series, documentary
// and telecast forums, so a film stays in Movies and a series in TV (and a
// headless --category search asks for one group only). The other sections —
// games (FitGirl's alone), programs, books, music, anime (its dedicated
// sources) — are never searched.
//
// A row carries no magnet: NNMClub hands out the .torrent file itself. The
// row therefore uses the link shape (see TorrentResult.link): the file is
// read only when the row is added, so a search costs the site one request.
// The page is windows-1251 Cyrillic; it is decoded as declared. Real swarm
// counts ride on every row, so reportsHealth is true.
const HOSTS = ["nnmclub.to", "nnm-club.me"];
const TRACKER_PATH = "/forum/tracker.php";
const RESULTS_TABLE = "forumline tablesorter";
const MAX_PAGE_BYTES = 4_000_000;

// The site's film forums, and its series/documentary/telecast forums. The
// children's section is split by what its forums hold: its films and cartoon
// films sit with Movies, its series and educational video with TV. Both
// lists are grouped from the forum list on the tracker search form.
export const NNM_MOVIE_FORUMS: readonly number[] = [
  216, 270, 218, 219, 954, 217, 1293, 1298, 318, 320, 677, 1177, 319, 678, 885, 908, 1310, 909,
  910, 911, 912, 1382, 220, 221, 222, 882, 889, 224, 225, 226, 227, 1296, 891, 1299, 682, 694,
  884, 1211, 693, 913, 228, 1150, 1311, 1313, 1312, 256, 257, 258, 883, 955, 905, 271, 1210, 264,
  265, 272, 1262, 266, 1294,
  // Children's films and cartoon films.
  731, 1345, 733, 1346, 1329, 1330, 1331, 1332, 1340, 890, 1336, 1337, 1338, 1339, 660,
];

export const NNM_TV_FORUMS: readonly number[] = [
  // Children's series and educational video.
  725, 729, 658,
  // Series, foreign and domestic.
  1219, 1221, 1220, 722, 768, 779, 1288, 787, 1141, 777, 786, 776, 785, 775, 1265, 1242, 1140,
  782, 773, 1142, 772, 771, 783, 1144, 804, 1290, 1300, 784, 774, 922, 770, 1320, 780, 781, 1322,
  769, 799, 800, 791, 793, 794, 796, 795,
  // Documentary brands, documentaries and telecasts, sport, humor.
  713, 706, 577, 894, 578, 580, 579, 953, 581, 806, 714, 761, 809, 924, 812, 576, 590, 591, 588,
  589, 598, 652, 599, 959, 956, 597, 593, 594, 819, 595, 587, 584, 586, 585, 600, 596, 1295, 614,
  603, 1308, 1309, 1206, 1194, 1062, 974, 609, 1263, 951, 975, 608, 607, 606, 750, 605, 604, 950,
  610, 613, 612, 653, 654, 611, 656,
  // Training video courses.
  466, 1319, 463, 958, 1223, 467, 464, 465, 1348, 469,
];

const ROW = /<tr class="prow[12]">([\s\S]*?)<\/tr>/g;
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function cleanTitle(raw: string): string {
  const text = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
      if (body[0] !== "#") return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
      const hex = body[1]!.toLowerCase() === "x";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
  return text.replace(/\s+/g, " ").trim();
}

// The tracker search form's fields, as the site's own form sends them: the
// chosen forums as f[], the words as nm, ordering by seeders for a search
// (o=10) and by creation for the empty-query browse (o=1), descending (s=2).
// sds=4 is the filter that keeps only torrents downloadable without an
// account, which is the only kind this source can hand over.
export function nnmSearchBody(query: string, forums: readonly number[]): URLSearchParams {
  const params = new URLSearchParams();
  for (const forum of forums) params.append("f[]", String(forum));
  params.set("nm", query.trim());
  params.set("o", query.trim() ? "10" : "1");
  params.set("s", "2");
  params.set("tm", "-1");
  params.set("shf", "1");
  params.set("sha", "1");
  params.set("ta", "-1");
  params.set("sns", "-1");
  params.set("sds", "4");
  return params;
}

async function fetchPage(
  host: string,
  forums: readonly number[],
  query: string,
  opts: SearchOptions,
): Promise<string> {
  const res = await fetchResilient(`https://${host}${TRACKER_PATH}`, {
    method: "POST",
    headers: { "User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
    body: nnmSearchBody(query, forums),
    signal: opts.signal,
    retries: 1,
  });
  if (!res.ok) throw new HttpError(res.status, `NNMClub returned ${res.status}`);
  const bytes = await readCapped(res, MAX_PAGE_BYTES);
  if (bytes === null) throw new HttpError(0, "NNMClub did not answer with a results page");
  return decodeText(bytes, res.headers.get("content-type"));
}

function toResult(row: string, host: string, source: SourceId): TorrentResult | null {
  const title = row.match(/<a class="genmed topictitle" href="viewtopic\.php\?t=\d+"><b>([\s\S]*?)<\/b><\/a>/)?.[1];
  const downloadId = row.match(/href="download\.php\?id=(\d+)"/)?.[1];
  const seeders = row.match(/class="seedmed"><b>(\d+)<\/b>/)?.[1];
  const leechers = row.match(/class="leechmed"><b>(\d+)<\/b>/)?.[1];
  if (title === undefined || downloadId === undefined || seeders === undefined || leechers === undefined) {
    return null;
  }
  const name = cleanTitle(title);
  if (!name) return null;
  const link = `https://${host}/forum/download.php?id=${downloadId}`;
  // No info hash is published with the row: the file the link leads to is
  // what names it, which is read only when the row is added (see feed.ts).
  const infoHash = LINK_KEY + createHash("sha1").update(link).digest("hex").slice(0, 16);
  const stamps = [...row.matchAll(/<u>(\d+)<\/u>/g)];
  const sizeBytes = Number(stamps[0]?.[1] ?? 0);
  const added = stamps.length > 1 ? Number(stamps[stamps.length - 1]![1]) : undefined;
  return {
    infoHash,
    name,
    sizeBytes,
    seeders: Number(seeders),
    leechers: Number(leechers),
    source,
    magnet: "",
    ...(added !== undefined ? { added } : {}),
    link,
  };
}

// The page's rows and what they parsed to. `rows` separates an empty results
// table from one whose rows could not be read at all.
function readNnmPage(
  html: string,
  host: string,
  source: SourceId,
): { rows: number; results: TorrentResult[] } {
  const byHash = new Map<string, TorrentResult>();
  let rows = 0;
  for (const m of html.matchAll(ROW)) {
    rows++;
    const r = toResult(m[1]!, host, source);
    if (r && !byHash.has(r.infoHash)) byHash.set(r.infoHash, r);
  }
  return { rows, results: [...byHash.values()] };
}

// Pure and exported so the reading is tested without a request.
export function parseNnmPage(html: string, host: string, source: SourceId): TorrentResult[] {
  return readNnmPage(html, host, source).results;
}

async function searchInForums(
  query: string,
  forums: readonly number[],
  source: SourceId,
  opts: SearchOptions = {},
): Promise<TorrentResult[]> {
  let lastError: unknown;
  for (const host of HOSTS) {
    try {
      const html = await fetchPage(host, forums, query, opts);
      if (!html.includes(RESULTS_TABLE)) {
        throw new HttpError(0, "NNMClub did not answer with a results page");
      }
      const { rows, results } = readNnmPage(html, host, source);
      if (rows > 0 && results.length === 0) {
        throw new HttpError(0, "NNMClub answered with no usable rows");
      }
      return results;
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      lastError = e;
    }
  }
  throw lastError;
}

export const nnmclubMovies: Source = {
  id: "nnmclub-movies",
  label: "NNMClub",
  groups: ["Movies"],
  homepage: "https://nnmclub.to",
  reportsHealth: true,
  search: (query, opts = {}) => searchInForums(query, NNM_MOVIE_FORUMS, "nnmclub-movies", opts),
};

export const nnmclubTv: Source = {
  id: "nnmclub-tv",
  label: "NNMClub",
  groups: ["TV"],
  homepage: "https://nnmclub.to",
  reportsHealth: true,
  search: (query, opts = {}) => searchInForums(query, NNM_TV_FORUMS, "nnmclub-tv", opts),
};
