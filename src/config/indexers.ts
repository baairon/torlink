import { promises as fs } from "node:fs";
import { configFile } from "./paths";
import { feedSource, QUERY_SLOT } from "../sources/feed";
import { setCustomSources } from "../sources/registry";
import { CUSTOM_SOURCE_PREFIX, type Source, type SourceGroup } from "../sources/types";
import { allowLocal } from "../util/bind";
import { decodeText } from "../util/decode";
import { cleanText, truncate } from "../util/format";

// The user's own indexers, written by hand under "indexers" in config.json.
// An indexer is a site or service that can be searched for torrents, which is
// a different thing from a tracker (the server that helps one torrent's peers
// find each other, config.json's "trackers"). Each becomes one more source:
//
//   { "name": "mine", "url": "https://host/search?q={query}", "categories": ["movies"] }
//
// An entry torlink cannot use is left out and explained, never guessed at, and
// the explanation names the entry by its name or position only: the URL can
// hold a key.

const GROUPS: Record<string, SourceGroup> = {
  games: "Games",
  movies: "Movies",
  tv: "TV",
  anime: "Anime",
};

export interface ParsedIndexers {
  sources: Source[];
  problems: string[];
}

function slugOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function categoriesOf(raw: unknown): SourceGroup[] | string {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return `"categories" must be a list`;
  const groups: SourceGroup[] = [];
  for (const c of raw) {
    const group = typeof c === "string" ? GROUPS[c.trim().toLowerCase()] : undefined;
    if (!group) return `unknown category ${JSON.stringify(c)} (games, movies, tv, anime)`;
    if (!groups.includes(group)) groups.push(group);
  }
  return groups;
}

export function parseIndexers(raw: unknown): ParsedIndexers {
  const out: ParsedIndexers = { sources: [], problems: [] };
  if (raw === undefined) return out;
  if (!Array.isArray(raw)) {
    out.problems.push(`"indexers" must be a list`);
    return out;
  }
  const taken = new Set<string>();
  raw.forEach((entry: unknown, i) => {
    const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const name = typeof e.name === "string" ? cleanText(e.name) : "";
    const slug = slugOf(name);
    const who = slug ? `indexer "${truncate(name, 24)}"` : `indexer #${i + 1}`;
    const skip = (reason: string): void => void out.problems.push(`${who} skipped: ${reason}`);

    if (!slug) return skip(`it needs a "name" with a letter or digit in it`);
    if (taken.has(slug)) return skip("its name is already used above");
    if (typeof e.url !== "string" || !/^https?:\/\//i.test(e.url) || !URL.canParse(e.url)) {
      return skip(`it needs a "url" starting with http:// or https://`);
    }
    if (!e.url.includes(QUERY_SLOT)) return skip(`its url has no ${QUERY_SLOT}`);
    // fetch refuses such an address outright, and the indexer would read as
    // one that never answers.
    const at = new URL(e.url);
    if (at.username || at.password) {
      return skip("its url carries a login (user:pass@), which torlink does not send");
    }
    const groups = categoriesOf(e.categories);
    if (typeof groups === "string") return skip(groups);

    // An indexer running on this machine has to stay reachable while torlink is
    // bound to an interface (see allowLocal in util/bind.ts).
    allowLocal(e.url);

    taken.add(slug);
    out.sources.push(feedSource({ id: `${CUSTOM_SOURCE_PREFIX}${slug}`, label: name, url: e.url, groups }));
  });
  return out;
}

// Read config.json's indexers and add them to the registry as sources. Called
// once at startup, before anything searches. Returns what had to be left out,
// for the caller to show.
export async function applyIndexers(): Promise<string[]> {
  let text: string;
  try {
    text = decodeText(await fs.readFile(configFile));
  } catch {
    return [];
  }
  let parsed: ParsedIndexers;
  try {
    parsed = parseIndexers((JSON.parse(text) as { indexers?: unknown } | null)?.indexers);
  } catch {
    return ["the file is not valid JSON, so nothing in it was read"];
  }
  setCustomSources(parsed.sources);
  return parsed.problems;
}
