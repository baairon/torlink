import { fetchResilient, HttpError, USER_AGENT } from "../util/net";
import { parseUnixSeconds } from "../util/format";
import { normalizeInfoHash } from "./magnet";
import { plainDescription, descriptionField } from "./description";
import type { SearchOptions, SourceId, TorrentResult } from "./types";

// The entities a WordPress feed writes, decoded in one pass. Chained
// replacements decode twice: &amp;lt; became &lt; and the next replace turned
// that into <, though the feed meant the three characters "&lt;".
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&#38;": "&",
  "&#038;": "&",
  "&#8211;": "-",
  "&#8212;": "-",
  "&#8217;": "'",
  "&#39;": "'",
  "&#039;": "'",
  "&apos;": "'",
  "&#8220;": '"',
  "&#8221;": '"',
  "&quot;": '"',
  "&lt;": "<",
  "&gt;": ">",
};

const ENTITY = /&(?:amp|lt|gt|quot|apos|#0?38|#0?39|#8211|#8212|#8217|#8220|#8221);/g;

export function unescapeEntities(s: string): string {
  return s.replace(ENTITY, (entity) => ENTITIES[entity] ?? entity);
}

function parseRssItems(xml: string, source: SourceId): TorrentResult[] {
  const items = xml.split("<item>").slice(1);
  const out: TorrentResult[] = [];
  for (const item of items) {
    const magnetMatch = item.match(/href="(magnet:\?xt=urn:btih:[^"]+)"/i);
    if (!magnetMatch) continue;
    const magnet = unescapeEntities(magnetMatch[1]!);
    // The same torrent reaches torlink from several sources, and the hash is
    // what tells them apart (dedupe, queue ids): a base32 btih from a feed must
    // become the 40-char hex every other source reports, or the same torrent
    // shows up twice and downloads twice.
    const rawHash = magnet.match(/urn:btih:([a-zA-Z0-9]+)/)?.[1];
    if (!rawHash) continue;
    const infoHash = normalizeInfoHash(rawHash);

    const name = unescapeEntities(item.match(/<title>(.*?)<\/title>/)?.[1] ?? "Unknown Title");
    const addedStr = item.match(/<pubDate>(.*?)<\/pubDate>/)?.[1] ?? "";
    // Date.parse returns NaN for anything it cannot read, and NaN is a number:
    // it would flow into a sort comparator and make the whole order
    // implementation-defined (see parseUnixSeconds).
    const added = parseUnixSeconds(addedStr) ?? 0;

    const description = plainDescription(descriptionField(item, "content:encoded")) ||
      plainDescription(descriptionField(item, "description")) || undefined;
    out.push({ infoHash, name, sizeBytes: 0, seeders: 0, leechers: 0, source, magnet, added, description });
  }
  return out;
}

const WP_FEED_PAGE_SIZE = 10;
const FEED_DEPTH = 3;
const DEEP_PAGE_RETRIES = 2;

// WordPress sorts search feeds by date, so without orderby=relevance an older
// post with an exact title match sinks below FEED_DEPTH pages of newer posts
// that merely mention the query's words.
function feedUrl(base: string, query: string, page: number): string {
  const q = query.trim();
  const url = q
    ? `${base}/?s=${encodeURIComponent(q)}&feed=rss2&orderby=relevance`
    : `${base}/feed/`;
  if (page <= 1) return url;
  return `${url}${q ? "&" : "?"}paged=${page}`;
}

async function fetchFeedPage(
  url: string,
  source: SourceId,
  opts: SearchOptions,
  retries?: number,
): Promise<string> {
  const res = await fetchResilient(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: opts.signal,
    ...(retries !== undefined ? { retries } : {}),
  });
  if (!res.ok) throw new HttpError(res.status, `${source} feed returned ${res.status}`);
  return res.text();
}

export async function fetchWordpressRss(
  base: string,
  source: SourceId,
  query: string,
  opts: SearchOptions = {},
): Promise<TorrentResult[]> {
  const first = await fetchFeedPage(feedUrl(base, query, 1), source, opts);
  const results = parseRssItems(first, source);

  const rawCount = first.split("<item>").length - 1;
  if (rawCount < WP_FEED_PAGE_SIZE) return results;

  const deeper = await Promise.all(
    Array.from({ length: FEED_DEPTH - 1 }, (_, i) =>
      fetchFeedPage(feedUrl(base, query, i + 2), source, opts, DEEP_PAGE_RETRIES)
        .then((xml) => parseRssItems(xml, source))
        .catch(() => [] as TorrentResult[]),
    ),
  );

  const seen = new Set(results.map((r) => r.infoHash));
  for (const r of deeper.flat()) {
    if (seen.has(r.infoHash)) continue;
    seen.add(r.infoHash);
    results.push(r);
  }
  return results;
}
