import { fetchResilient, HttpError, USER_AGENT } from "../util/net";
import { parseSize } from "../util/format";
import { parseMagnet } from "./magnet";
import { unescapeEntities } from "./rss";
import type { SearchOptions, Source, SourceGroup, SourceId, TorrentResult } from "./types";

// RuTor (rutor.info, with rutor.is as its mirror) is a general index with a
// public HTML search: no login, no API. Its own categories are mapped to
// English names and the torlink sidebar groups below, and the full list is
// maintained even though only two source objects search it today. Like The
// Pirate Bay, RuTor is split by sidebar group: the Movies source searches the
// categories mapped to Movies and tags its rows "rutor-movies", the TV source
// does the same with "rutor-tv", so a movie release stays in the Movies tab
// and a series release in TV (and a headless --category search asks for one
// group only). Categories mapped to no fed group — Games and Anime, which
// stay with FitGirl and their dedicated sources, Software until the sidebar
// gains one, and the rest — are never searched. One title's releases can sit
// in several categories, so each source asks each of its categories in turn.
// Every row carries a magnet link holding the site's own trackers, and real
// swarm counts, so reportsHealth is true.
const HOSTS = ["rutor.info", "rutor.is"];

// RuTor's categories, from the search form on the site, in the order it lists
// them. `name` is the English equivalent of the site's Russian label; `group`
// is the sidebar tab the category belongs to, or null when the site category
// has no torlink equivalent.
export interface RutorCategory {
  id: number;
  name: string;
  group: SourceGroup | null;
}

export const RUTOR_CATEGORIES: readonly RutorCategory[] = [
  { id: 0, name: "All", group: null },
  { id: 1, name: "Foreign films", group: "Movies" },
  { id: 5, name: "Domestic films", group: "Movies" },
  { id: 12, name: "Documentaries", group: "Movies" },
  { id: 4, name: "Foreign TV series", group: "TV" },
  { id: 16, name: "Domestic TV series", group: "TV" },
  { id: 6, name: "TV", group: "TV" },
  { id: 7, name: "Animation", group: null },
  { id: 10, name: "Anime", group: "Anime" },
  { id: 2, name: "Music", group: null },
  { id: 8, name: "Games", group: "Games" },
  { id: 9, name: "Software", group: null },
  { id: 13, name: "Sports & Health", group: null },
  { id: 15, name: "Humor", group: null },
  { id: 14, name: "Home & Living", group: null },
  { id: 11, name: "Books", group: null },
  { id: 3, name: "Other", group: null },
  { id: 17, name: "Foreign releases", group: null },
];

// The categories each RuTor source searches: those mapped to its sidebar
// group. The rest of the list above is maintained for the day a group gains
// a tab (Software is the obvious next one).
function categoriesForGroup(group: SourceGroup): readonly RutorCategory[] {
  return RUTOR_CATEGORIES.filter((c) => c.group === group);
}

const MOVIE_CATEGORIES = categoriesForGroup("Movies");
const TV_CATEGORIES = categoriesForGroup("TV");

// /search/{page}/{category}/{method}{field}0/{sort}/{query}: page 0, one
// mapped category, method 1 (every word of the query) in field 0 (the title
// alone), sort 2 (most seeders first). These are the choices the page's own
// form makes. One page holds 100 rows.
const SEARCH_PATH = "/search/0";
// /browse/{page}/{category}/{user}/{sort}: the newest rows of one mapped
// category, for the empty query.
const BROWSE_PATH = "/browse/0";
const MAX_RESULTS = 100;

// The results table. A page without it is an error document or a mirror
// answering with something else, never a search that found nothing (a search
// with no matches still draws the empty table).
const INDEX = 'id="index"';

// The site reads the query from the path, so a slash would cut it short, and
// an ampersand is where its own search stops (its form swaps & for AND before
// submitting). Both separate words as well as a space does. Everything else is
// percent-encoded, which carries the Cyrillic titles the index is filed under.
// Pure and exported so the asking is tested without a request.
export function rutorPath(query: string, category: number): string {
  const q = query
    .replace(/[&/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!q) return `${BROWSE_PATH}/${category}/0/0`;
  return `${SEARCH_PATH}/${category}/100/2/${encodeURIComponent(q)}/`;
}

async function fetchPage(url: string, opts: SearchOptions): Promise<string> {
  const res = await fetchResilient(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: opts.signal,
    retries: 1,
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(res.status, `RuTor returned ${res.status}`);
  }
  return res.text();
}

async function searchCategory(
  host: string,
  path: string,
  source: SourceId,
  opts: SearchOptions,
): Promise<TorrentResult[]> {
  const html = await fetchPage(`https://${host}${path}`, opts);
  if (!html.includes(INDEX)) {
    throw new HttpError(0, "RuTor did not answer with a results page");
  }
  const { rows, results } = readRutorPage(html, source);
  // Rows were drawn but none could be read: the markup changed or every
  // magnet was unusable. That is a broken answer, not an empty search.
  if (rows > 0 && results.length === 0) {
    throw new HttpError(0, "RuTor answered with no usable rows");
  }
  return results;
}

async function searchInCategories(
  query: string,
  categories: readonly RutorCategory[],
  source: SourceId,
  opts: SearchOptions = {},
): Promise<TorrentResult[]> {
  const paths = categories.map((c) => rutorPath(query, c.id));
  let lastError: unknown;
  for (const host of HOSTS) {
    try {
      const pages = await Promise.all(
        paths.map((path) => searchCategory(host, path, source, opts)),
      );
      const byHash = new Map<string, TorrentResult>();
      for (const results of pages) {
        for (const r of results) {
          if (!byHash.has(r.infoHash)) byHash.set(r.infoHash, r);
        }
      }
      return [...byHash.values()]
        .sort((a, b) => b.seeders - a.seeders)
        .slice(0, MAX_RESULTS);
    } catch (e) {
      // The caller's own cancel passes through as it came.
      if (opts.signal?.aborted) throw e;
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new HttpError(0, "RuTor unreachable");
}

// One row of the results table. The stripes alternate between two class names,
// and the page's header row (class backgr) is left out by the same match.
const ROW = /<tr class="(?:gai|tum)"[^>]*>([\s\S]*?)<\/tr>/g;

// The date cell, first in every row: "25&nbsp;Авг&nbsp;25", the month as the
// site abbreviates it.
const DATE = /^(\d{1,2})&nbsp;(\S+)&nbsp;(\d{2})$/;
const MONTHS: Record<string, number> = {
  Янв: 1,
  Фев: 2,
  Мар: 3,
  Апр: 4,
  Май: 5,
  Июн: 6,
  Июл: 7,
  Авг: 8,
  Сен: 9,
  Окт: 10,
  Ноя: 11,
  Дек: 12,
};

// Midnight UTC of that day. The site shows Moscow time, which a relative age
// never notices. A date that does not read leaves `added` out rather than
// guessing one.
function addedOf(cell: string): number | undefined {
  const m = DATE.exec(cell);
  const month = m ? MONTHS[m[2]!] : undefined;
  if (!m || month === undefined) return undefined;
  return Math.floor(Date.UTC(2000 + Number(m[3]), month - 1, Number(m[1])) / 1000);
}

// "<img …/>&nbsp;2" → 2. A count the row does not carry reads as zero.
function countOf(span: string | undefined): number {
  return Number(span?.replace(/<[^>]*>/g, "").match(/\d+/)?.[0] ?? 0);
}

function toResult(row: string, source: SourceId): TorrentResult | null {
  const magnet = row.match(/href="(magnet:[^"]*)"/)?.[1];
  const parsed = magnet ? parseMagnet(unescapeEntities(magnet)) : null;
  // A row without a usable magnet has nothing to add the torrent by.
  if (!parsed) return null;

  const name = unescapeEntities(
    row.match(/href="\/torrent\/\d+\/[^"]*">([\s\S]*?)<\/a>/)?.[1] ?? "",
  ).trim();
  // The size cell is the right-aligned one with a unit; the comment count
  // before it (on rows that have one) is a bare number and does not match.
  const size = row.match(/<td align="right">\s*([\d.]+)&nbsp;([KMGT]?B)\s*<\/td>/i);
  const date = row.match(/^<td>([^<]*)<\/td>/)?.[1];
  const added = date === undefined ? undefined : addedOf(date);

  return {
    infoHash: parsed.infoHash,
    name: name || parsed.infoHash,
    sizeBytes: size ? parseSize(`${size[1]} ${size[2]}`) : 0,
    seeders: countOf(row.match(/<span class="green">([\s\S]*?)<\/span>/)?.[1]),
    leechers: countOf(row.match(/<span class="red">([\s\S]*?)<\/span>/)?.[1]),
    source,
    // The site's own magnet, byte for byte: it names the trackers the swarm is
    // actually announced to.
    magnet: parsed.magnet,
    ...(added !== undefined ? { added } : {}),
  };
}

// The page's rows and what they parsed to. `rows` separates an empty results
// table from one whose rows could not be read at all.
function readRutorPage(
  html: string,
  source: SourceId,
): { rows: number; results: TorrentResult[] } {
  const byHash = new Map<string, TorrentResult>();
  let rows = 0;
  for (const m of html.matchAll(ROW)) {
    rows++;
    const r = toResult(m[1]!, source);
    if (r && !byHash.has(r.infoHash)) byHash.set(r.infoHash, r);
  }
  return { rows, results: [...byHash.values()] };
}

// Pure and exported so the reading is tested without a request.
export function parseRutorPage(html: string, source: SourceId): TorrentResult[] {
  return readRutorPage(html, source).results;
}

export const rutorMovies: Source = {
  id: "rutor-movies",
  label: "RuTor",
  groups: ["Movies"],
  homepage: "https://rutor.info",
  reportsHealth: true,
  search: (query, opts = {}) =>
    searchInCategories(query, MOVIE_CATEGORIES, "rutor-movies", opts),
};

export const rutorTv: Source = {
  id: "rutor-tv",
  label: "RuTor",
  groups: ["TV"],
  homepage: "https://rutor.info",
  reportsHealth: true,
  search: (query, opts = {}) => searchInCategories(query, TV_CATEGORIES, "rutor-tv", opts),
};
