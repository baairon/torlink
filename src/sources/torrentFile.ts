import { promises as fs } from "node:fs";
import parseTorrent from "parse-torrent";
import { localhostAsAddress } from "../util/bind";
import { USER_AGENT } from "../util/net";
import { buildMagnet, parseMagnet, type ParsedMagnet } from "./magnet";

// A .torrent is metadata, not payload: even a torrent with tens of thousands of
// pieces stays in the low megabytes. The cap is what keeps a mis-named disk
// image dropped in the watch folder from being pulled into memory whole.
const MAX_TORRENT_BYTES = 16 * 1024 * 1024;

// The same read, from bytes already in hand rather than a path. The HTTP add
// API needs this: it accepts an uploaded .torrent, and must never be able to
// point the daemon at a local file (see runtime.ts's allowTorrentPath).
export async function magnetFromTorrentBytes(bytes: Uint8Array): Promise<ParsedMagnet | null> {
  try {
    if (bytes.length === 0 || bytes.length > MAX_TORRENT_BYTES) return null;
    return await readParsed(bytes);
  } catch {
    return null;
  }
}

export async function magnetFromTorrentFile(path: string): Promise<ParsedMagnet | null> {
  try {
    const stat = await fs.stat(path);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_TORRENT_BYTES) return null;
    const buf = await fs.readFile(path);
    return await readParsed(new Uint8Array(buf));
  } catch {
    return null;
  }
}

async function readParsed(bytes: Uint8Array): Promise<ParsedMagnet | null> {
  // A .torrent is a bencoded dictionary. Checked here because parse-torrent
  // takes any 20 bytes for a raw info hash, a short error page included.
  if (bytes[0] !== 0x64 || bytes.length === 20) return null;
  const parsed = await parseTorrent(bytes);
  const infoHash = parsed?.infoHash?.toLowerCase();
  if (!infoHash) return null;
  const name = parsed.name || infoHash;
  // Carry the file's own announce list into the magnet. Without it a torrent
  // that isn't on the public DHT — a private tracker, a small private swarm —
  // sits at zero peers forever, and on a private tracker the passkey that
  // makes an announce work at all lives in that URL.
  const announce = Array.isArray(parsed.announce)
    ? parsed.announce.filter((url): url is string => typeof url === "string")
    : [];
  // A private torrent (BEP 27) is announced to the trackers it names and
  // nowhere else, so the public fallbacks stay out of its magnet. The bytes go
  // back with the answer: whoever adds this keeps the file (keepTorrent in
  // download/persist.ts), so the download starts from it and not from a magnet.
  const isPrivate = parsed.private === true;
  return {
    infoHash,
    name,
    magnet: buildMagnet(infoHash, name, announce, isPrivate ? [] : undefined),
    torrentFile: bytes,
    ...(isPrivate ? { private: true } : {}),
  };
}

// How long a link gets, redirects and body together.
export const LINK_TIMEOUT_MS = 45_000;

const MAX_HOPS = 5;

// Read a body up to the cap and no further. Nothing says the address really
// leads to a .torrent until the bytes have been parsed, so nothing larger than
// one is ever held.
async function readCapped(res: Response): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_TORRENT_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

// Follow a row's link (TorrentResult.link) to its torrent, when that row is
// added. The address answers with the .torrent itself, or passes on to a
// magnet link, and either is the answer. One request per hop and no retry: at
// the site every request can count as a download.
//
// Every failure is worded here, without the address or anything it redirected
// to: either can hold the user's key.
export async function readTorrentLink(
  link: string,
  timeoutMs: number = LINK_TIMEOUT_MS,
): Promise<ParsedMagnet> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const silent = (): Error =>
    new Error(
      deadline.aborted
        ? `the torrent link did not answer in ${timeoutMs / 1000}s`
        : "the torrent link did not answer",
    );

  let url = link;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res: Response;
    try {
      res = await fetch(localhostAsAddress(url), {
        headers: { "User-Agent": USER_AGENT },
        redirect: "manual",
        signal: deadline,
      });
    } catch {
      throw silent();
    }

    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (next !== null) {
      await res.body?.cancel().catch(() => {});
      const magnet = parseMagnet(next);
      if (magnet) return magnet;
      if (!URL.canParse(next, url)) break;
      url = new URL(next, url).href;
      if (!/^https?:\/\//i.test(url)) break;
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`the torrent link returned ${res.status}`);
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await readCapped(res);
    } catch {
      throw silent();
    }
    const parsed = bytes ? await magnetFromTorrentBytes(bytes) : null;
    if (parsed) return parsed;
    break;
  }
  throw new Error("the torrent link did not lead to a torrent");
}
