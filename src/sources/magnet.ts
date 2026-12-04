const TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.dler.org:6969/announce",
  // HTTP(S) endpoints so peer discovery still works where UDP is blocked or
  // mangled (VPN exit nodes, strict NATs): DHT and udp:// are both UDP.
  "http://tracker.opentrackr.org:1337/announce",
  "http://tracker.openbittorrent.com:80/announce",
  "http://tracker.dler.org:6969/announce",
  "https://tracker.tamersunion.org:443/announce",
];

// extraTrackers come first and win on duplicates: a torrent that carries its own
// announce list means that list, and the public defaults are only a fallback.
// A private torrent takes no fallback at all (see torrentFile.ts).
export function buildMagnet(
  infoHash: string,
  name: string,
  extraTrackers: string[] = [],
  fallback: readonly string[] = TRACKERS,
): string {
  const dn = encodeURIComponent(name);
  const seen = new Set<string>();
  const trackers = [...extraTrackers, ...fallback].filter((t) => {
    const url = t.trim();
    if (!url || seen.has(url)) return false;
    seen.add(url);
    return true;
  });
  const tr = trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
  return `magnet:?xt=urn:btih:${infoHash}&dn=${dn}${tr}`;
}

const MAGNET_RE = /xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})/i;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32ToHex(b32: string): string | null {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const c of b32.toUpperCase()) {
    const idx = BASE32.indexOf(c);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out += ((value >>> bits) & 0xff).toString(16).padStart(2, "0");
      value &= (1 << bits) - 1;
    }
  }
  return out.length === 40 ? out : null;
}

export function normalizeInfoHash(raw: string): string {
  return raw.length === 32 ? (base32ToHex(raw) ?? raw.toLowerCase()) : raw.toLowerCase();
}

export interface ParsedMagnet {
  infoHash: string;
  name: string;
  magnet: string;
  // Only on what was read out of a .torrent file: the file's own bytes, and
  // whether it marks its torrent private (BEP 27).
  torrentFile?: Uint8Array;
  private?: boolean;
}

export function parseMagnet(input: string): ParsedMagnet | null {
  const s = input.trim();
  if (!/^magnet:\?/i.test(s)) return null;
  const m = MAGNET_RE.exec(s);
  if (!m) return null;
  const infoHash = normalizeInfoHash(m[1]!);
  let name = infoHash;
  try {
    const dn = new URL(s).searchParams.get("dn");
    if (dn) name = dn;
  } catch {}
  return { infoHash, name, magnet: s };
}

// Anchored to the whole input so an ordinary search query is never mistaken for a
// hash: only a string that is *nothing but* a 40-char hex or 32-char base32 info
// hash counts. Same character classes as MAGNET_RE's xt group.
const INFOHASH_RE = /^([a-f0-9]{40}|[a-z2-7]{32})$/i;

export function isInfoHash(input: string): boolean {
  return INFOHASH_RE.test(input.trim());
}

// Accepts either a magnet URI or a bare info hash. A bare hash is normalized and
// wrapped with the default public trackers via buildMagnet, so it downloads over
// the DHT (enabled by default in the Node client) plus those trackers, exactly
// like any other magnet. Returns null for anything that is neither.
export function parseInput(input: string): ParsedMagnet | null {
  const s = input.trim();
  const magnet = parseMagnet(s);
  if (magnet) return magnet;
  if (!isInfoHash(s)) return null;
  const infoHash = normalizeInfoHash(s);
  return { infoHash, name: infoHash, magnet: buildMagnet(infoHash, infoHash) };
}

// Exported for the queue: when a download resumes from its stored .torrent the
// magnet is no longer what reaches webtorrent, so the trackers merged onto it
// from sibling sources have to be handed over separately.
export function trackersOf(magnet: string): string[] | null {
  const s = magnet.trim();
  if (!/^magnet:\?/i.test(s)) return null;
  try {
    return new URL(s).searchParams.getAll("tr").map((t) => t.trim()).filter(Boolean);
  } catch {
    return null;
  }
}

// A magnet's announce list is part of what a source knows about the torrent, so
// when the same infohash arrives from several sources their lists get folded
// together rather than the extras thrown away. `primary` is returned byte for
// byte with only the trackers it is missing appended, which keeps every other
// parameter it carries (xl, ws, so) intact — unlike rebuilding through
// buildMagnet(). Order does not matter to a client: every tr in a magnet ends up
// in one announce list and all of them are contacted.
export function mergeMagnetTrackers(primary: string, others: string[]): string {
  const own = trackersOf(primary);
  if (!own) return primary;
  const seen = new Set(own);
  const extra: string[] = [];
  for (const other of others) {
    for (const url of trackersOf(other) ?? []) {
      if (seen.has(url)) continue;
      seen.add(url);
      extra.push(url);
    }
  }
  if (extra.length === 0) return primary;
  return primary.trim() + extra.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
}
