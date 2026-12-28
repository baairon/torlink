import { createHash } from "node:crypto";
import { localhostAsAddress } from "../util/bind";
import { decodeText } from "../util/decode";
import { fetchResilient, HttpError, readCapped, USER_AGENT } from "../util/net";
import { cleanText, parseSize, parseUnixSeconds, truncate } from "../util/format";
import { buildMagnet, normalizeInfoHash, parseMagnet, type ParsedMagnet } from "./magnet";
import { plainDescription } from "./description";
import {
  LINK_KEY,
  type SearchOptions,
  type Source,
  type SourceGroup,
  type SourceId,
  type TorrentResult,
} from "./types";

// An indexer the user added (config/indexers.ts): a URL with a {query} slot
// that answers a search with an RSS or Atom feed. torlink knows nothing about
// what is behind the URL.
// The asking (a key, a category filter, a sort order) lives in the URL and is
// sent as written; the answer is read by shape, so no site, proxy or product
// is named anywhere in this file:
//
//   - a row is a feed item or entry
//   - what it offers is, best first: the first magnet link found anywhere in
//     it; else its own .torrent file, the address an element typed as a
//     torrent points at or a link ending in .torrent; else a field whose name
//     says hash and whose value is an info hash
//   - seeders, leechers and size are fields with those names, written as an
//     element (<x:seeders>12</x:seeders>) or as a name and value pair
//     (<x:attr name="seeders" value="12"/>), under any namespace prefix
//
// Three rules keep that from guessing. A row that offers none of the three is
// dropped and counted, never given an identity. A .torrent file is not fetched
// here: it is read when the row is added, so a search costs the site one
// request. A count the feed did not carry is unknown for that row, never zero.

export const QUERY_SLOT = "{query}";

// What the headless search gives every source by default. A built-in host has
// known manners; a URL from a config file does not, so the request carries the
// limit itself and the TUI is never left waiting on it.
export const FEED_TIMEOUT_MS = 45_000;

// One page's worth, the same ceiling the built-in sources keep.
const MAX_ROWS = 100;

// A page of rows is tens of kilobytes; nothing an indexer answers a search
// with comes near this.
const MAX_FEED_MB = 8;

export interface FeedSourceOptions {
  id: SourceId;
  label: string;
  url: string;
  groups: readonly SourceGroup[];
}

export interface FeedReport {
  // Rows the feed held.
  read: number;
  // Rows dropped for offering no magnet link, .torrent file or info hash.
  skipped: number;
}

const reports = new WeakMap<TorrentResult[], FeedReport>();

// The report for a result list a feed source returned, undefined for any other
// list. Keyed on the list itself, so a cached answer keeps its report.
export function feedReportOf(results: TorrentResult[]): FeedReport | undefined {
  return reports.get(results);
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// One pass, so a doubly escaped value comes down one level and no further.
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== "#") return NAMED[body.toLowerCase()] ?? whole;
    const hex = body[1]!.toLowerCase() === "x";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

// The name after any namespace prefix. Prefixes are a document's own choice
// and are never read.
function local(name: string): string {
  return name.slice(name.lastIndexOf(":") + 1).toLowerCase();
}

interface Field {
  name: string;
  value: string;
}

const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const TOKEN =
  /<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

// CDATA is literal, everything else is escaped.
function textOf(inner: string): string {
  const literal: string[] = [];
  const escaped = inner.replace(CDATA, (_, text: string) => `\u0000${literal.push(text) - 1}\u0000`);
  return decodeEntities(escaped)
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => literal[Number(i)]!)
    .trim();
}

// The field an element typed as a torrent leaves behind. No XML name has a
// space in it, so nothing a feed writes can be read as this.
const TORRENT_FILE = "torrent file";

// Everything an item says about itself, flattened to name and value: each leaf
// element's text, each attribute, and each element that is itself a name and
// value pair. Markup inside CDATA is text, never structure.
function fieldsOf(item: string): Field[] {
  const fields: Field[] = [];
  let open: { name: string; from: number } | null = null;
  for (const m of item.matchAll(TOKEN)) {
    const name = m[2];
    if (name === undefined) continue;
    if (m[1]) {
      if (open?.name === name) {
        fields.push({ name: local(name), value: textOf(item.slice(open.from, m.index)) });
      }
      open = null;
      continue;
    }
    const attrs = new Map<string, string>();
    for (const a of (m[3] ?? "").matchAll(ATTR)) {
      attrs.set(local(a[1]!), decodeEntities(a[2] ?? a[3] ?? "").trim());
    }
    const key = attrs.get("name");
    const value = attrs.get("value");
    if (key !== undefined && value !== undefined) fields.push({ name: key.toLowerCase(), value });
    else for (const [attr, v] of attrs) fields.push({ name: attr, value: v });
    // An element that says it is a torrent (an RSS enclosure, an Atom
    // enclosure link) names the file by url or href. Taken here, element by
    // element, so the address stays with the type that vouches for it.
    const file = attrs.get("url") ?? attrs.get("href");
    if (file !== undefined && /bittorrent/i.test(attrs.get("type") ?? "")) {
      fields.push({ name: TORRENT_FILE, value: file });
    }
    open = m[4] ? null : { name, from: m.index + m[0].length };
  }
  return fields;
}

function pick(fields: Field[], name: RegExp, value: RegExp = /\S/): string | undefined {
  return fields.find((f) => name.test(f.name) && value.test(f.value))?.value;
}

function count(fields: Field[], name: RegExp): number | undefined {
  const raw = pick(fields, name, /^\d{1,9}$/);
  return raw === undefined ? undefined : Number(raw);
}

// The first magnet link anywhere in the item: its link, its enclosure, or the
// markup of its description, escaped once or twice.
function magnetIn(item: string): ParsedMagnet | null {
  const flat = decodeEntities(item.replace(/<!\[CDATA\[|\]\]>/g, " "));
  for (const m of flat.matchAll(/magnet:\?[^\s"'<>]+/gi)) {
    const parsed = parseMagnet(decodeEntities(m[0]));
    if (parsed) return parsed;
  }
  return null;
}

function sizeOf(fields: Field[], magnet: string): number {
  const raw = pick(fields, /^(size|contentlength)$/);
  const bytes = raw === undefined ? 0 : /^\d+$/.test(raw) ? Number(raw) : parseSize(raw);
  if (bytes > 0) return bytes;
  return Number(magnet.match(/[?&]xl=(\d+)/)?.[1] ?? 0);
}

// How a .torrent address may begin: with http(s), or, when the feed's own
// address is known, with no scheme at all (relative to the feed).
const ABSOLUTE = "https?://";
const OR_RELATIVE = "(?:https?://|(?![a-z][a-z0-9+.-]*:))";
const fileAddress = (lead: string): { typed: RegExp; link: RegExp } => ({
  typed: new RegExp(`^${lead}\\S+$`, "i"),
  link: new RegExp(`^${lead}[^\\s?#]+\\.torrent(?:[?#]\\S*)?$`, "i"),
});
const FILE_ABSOLUTE = fileAddress(ABSOLUTE);
const FILE_OR_RELATIVE = fileAddress(OR_RELATIVE);

// The row's own .torrent file: what an element typed as a torrent points at,
// else a link whose path ends in .torrent. A link to a page is neither.
function torrentFileOf(fields: Field[], base?: string): string | undefined {
  const shape = base === undefined ? FILE_ABSOLUTE : FILE_OR_RELATIVE;
  const raw =
    pick(fields, new RegExp(`^${TORRENT_FILE}$`), shape.typed) ??
    pick(fields, /^(link|url|href)$/, shape.link);
  if (raw === undefined || /^https?:\/\//i.test(raw)) return raw;
  return URL.canParse(raw, base) ? new URL(raw, base).href : undefined;
}

// An item cut at the first CDATA that never closes, for reading its fields.
// Nothing after that point can be told from text, and every pattern that reads
// a CDATA section would run to the end of the item looking for the close, once
// per opening. A magnet link is still looked for in the whole item.
function closed(item: string): string {
  const stray = item.indexOf("<![CDATA[", item.lastIndexOf("]]>") + 1);
  return stray === -1 ? item : item.slice(0, stray);
}

function toResult(item: string, source: SourceId, base?: string): TorrentResult | null {
  const fields = fieldsOf(closed(item));
  const title = pick(fields, /^title$/);

  let id: (ParsedMagnet & { link?: string }) | null = magnetIn(item);
  if (!id) {
    const hash = pick(fields, /hash|btih/, /^([a-f0-9]{40}|[a-z2-7]{32})$/i);
    const infoHash = hash === undefined ? undefined : normalizeInfoHash(hash);
    const link = torrentFileOf(fields, base);
    if (link !== undefined) {
      // Added through its file even when the feed gives an info hash too. A
      // magnet built from the bare hash would announce it to the public
      // trackers and the DHT, and nothing in a feed says whether the torrent is
      // private; its own file does.
      const key = infoHash ?? LINK_KEY + createHash("sha1").update(link).digest("hex").slice(0, 16);
      id = { infoHash: key, name: "untitled", magnet: "", link };
    } else if (infoHash !== undefined) {
      id = { infoHash, name: infoHash, magnet: buildMagnet(infoHash, title ?? infoHash) };
    } else {
      return null;
    }
  }

  const seeders = count(fields, /^seed(er)?s?$/);
  // A feed that reports leechers is taken at its word. One that only counts
  // everyone connected, under "peers", leaves them to be worked out.
  const peers = count(fields, /^peers?$/);
  const leechers =
    count(fields, /^leech(er)?s?$/) ?? (peers === undefined ? 0 : Math.max(0, peers - (seeders ?? 0)));
  const added = parseUnixSeconds(pick(fields, /^(pubdate|published|updated|date)$/));

  return {
    infoHash: id.infoHash,
    name: title ?? id.name,
    sizeBytes: sizeOf(fields, id.magnet),
    seeders: seeders ?? 0,
    leechers,
    source,
    magnet: id.magnet,
    description: plainDescription(pick(fields, /^(description|summary|content|encoded)$/)) || undefined,
    ...(added !== undefined ? { added } : {}),
    ...(seeders !== undefined ? { healthKnown: true } : {}),
    ...(id.link !== undefined ? { link: id.link } : {}),
  };
}

// The inside of every item or entry, in order. One lazy pattern over the whole
// document would read to its end again for each opening tag that never
// closes, which a broken feed stretches from milliseconds into minutes with
// the whole app waiting on it. This reads the document once: a kind of row
// with no close left ahead is not looked for again.
function* itemsOf(document: string): Generator<string> {
  // Past the last ">" no tag can end.
  const xml = document.slice(0, document.lastIndexOf(">") + 1);
  const open = /<(item|entry)(?:\s[^>]*)?>/gi;
  const unclosed = new Set<string>();
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    const tag = m[1]!.toLowerCase();
    if (unclosed.has(tag)) continue;
    const close = new RegExp(`</${tag}\\s*>`, "gi");
    close.lastIndex = open.lastIndex;
    const end = close.exec(xml);
    if (!end) {
      unclosed.add(tag);
      continue;
    }
    yield xml.slice(open.lastIndex, end.index);
    open.lastIndex = close.lastIndex;
  }
}

const FEED_ROOT = /<(rss|feed|rdf:rdf|channel)[\s>]/i;

export interface ReadFeed extends FeedReport {
  // False when the document is not a feed at all (a login page, an error
  // document): a failed source, not a search with no matches.
  isFeed: boolean;
  results: TorrentResult[];
}

// Pure and exported so the reading is tested without a request. `base` is the
// address the feed came from, for a row whose .torrent address is relative.
export function readFeed(xml: string, source: SourceId, base?: string): ReadFeed {
  const byHash = new Map<string, TorrentResult>();
  let read = 0;
  let skipped = 0;
  for (const item of itemsOf(xml)) {
    read += 1;
    const row = toResult(item, source, base);
    if (!row) skipped += 1;
    else if (!byHash.has(row.infoHash)) byHash.set(row.infoHash, row);
  }
  // Stable, so rows with no counts keep the order the feed gave them.
  const results = [...byHash.values()].sort((a, b) => b.seeders - a.seeders).slice(0, MAX_ROWS);
  return { isFeed: read > 0 || FEED_ROOT.test(xml), read, skipped, results };
}

// What a document that is not a feed says about itself, when it says anything:
// an error element with a description. Printed, so it is cleaned and cut, and
// whatever it repeats from the request is taken out: a key travels in the
// query, or as a long segment of the path.
function complaintIn(xml: string, url: string): string {
  const attrs = xml.match(/<error\b([^>]*)>/i)?.[1] ?? "";
  for (const a of attrs.matchAll(ATTR)) {
    if (local(a[1]!) !== "description") continue;
    let text = decodeEntities(a[2] ?? a[3] ?? "").trim();
    const asked = new URL(url);
    const keys = [
      ...[...asked.searchParams.values()].filter((value) => value.length >= 4),
      ...asked.pathname.split("/").filter((segment) => segment.length >= 16),
    ];
    for (const key of keys) text = text.split(key).join("…");
    if (text) return `: ${truncate(cleanText(text), 80)}`;
  }
  return "";
}

// The encoding a feed names for itself in its XML declaration. Read from the
// bytes: every encoding this can tell apart spells the declaration in ASCII.
function declaredEncoding(body: Uint8Array): string | undefined {
  const head = Buffer.from(body.subarray(0, 200)).toString("latin1");
  return head.match(/^\s*<\?xml\b[^>]*?\bencoding\s*=\s*["']([^"']+)["']/i)?.[1];
}

// Every failure is reworded here, by label alone. The URL can hold a key, and
// the errors fetch and fetchResilient raise quote the URL they were given.
async function search(
  o: FeedSourceOptions,
  query: string,
  opts: SearchOptions = {},
): Promise<TorrentResult[]> {
  const url = o.url.split(QUERY_SLOT).join(encodeURIComponent(query.trim()));
  const timeout = AbortSignal.timeout(FEED_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  let status = 0;
  let contentType: string | null = null;
  let body: Uint8Array | null;
  try {
    const res = await fetchResilient(localhostAsAddress(url), {
      headers: { "User-Agent": USER_AGENT },
      signal,
      retries: 1,
    });
    status = res.status;
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new HttpError(status);
    }
    contentType = res.headers.get("content-type");
    body = await readCapped(res, MAX_FEED_MB * 1024 * 1024);
  } catch (e) {
    // The caller's own cancel passes through as it came.
    if (opts.signal?.aborted) throw e;
    if (e instanceof HttpError && e.status > 0) status = e.status;
    if (timeout.aborted) {
      throw new HttpError(0, `${o.label} did not answer in ${FEED_TIMEOUT_MS / 1000}s`);
    }
    throw new HttpError(status, status > 0 ? `${o.label} returned ${status}` : `${o.label} did not answer`);
  }

  if (body === null) throw new HttpError(0, `${o.label} answered with more than ${MAX_FEED_MB} MB`);
  // Not every feed is UTF-8. One that is not says so itself, or its server
  // does, and its names would read as noise if that went unheard.
  const xml = decodeText(
    body,
    declaredEncoding(body),
    contentType?.match(/charset\s*=\s*["']?([^"';\s]+)/i)?.[1],
  );

  const feed = readFeed(xml, o.id, url);
  if (!feed.isFeed) {
    throw new HttpError(0, `${o.label} did not answer with a feed${complaintIn(xml, url)}`);
  }
  // Rows that all had to be dropped are a source that cannot be used as it is,
  // not a search that found nothing, and the two must not look alike.
  if (feed.read > 0 && feed.results.length === 0) {
    throw new HttpError(
      0,
      `${o.label} answered with ${feed.read} row${feed.read === 1 ? "" : "s"}, none with a magnet link, a .torrent file or an info hash`,
    );
  }
  reports.set(feed.results, { read: feed.read, skipped: feed.skipped });
  return feed.results;
}

export function feedSource(o: FeedSourceOptions): Source {
  return {
    id: o.id,
    label: o.label,
    ...(o.groups.length > 0 ? { groups: o.groups } : {}),
    // The origin alone: the path and query can hold the user's key.
    homepage: new URL(o.url).origin,
    // Decided row by row (TorrentResult.healthKnown).
    reportsHealth: false,
    search: (query, opts) => search(o, query, opts),
  };
}
