import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { magnetFromTorrentBytes, magnetFromTorrentFile, readTorrentLink } from "./torrentFile";
import { setBindAddress, uninstallBindShim } from "../util/bind";

// Hand-rolled bencode, so the fixture is a real .torrent parse-torrent accepts
// rather than a checked-in binary blob.
function bstr(s: string): Buffer {
  const b = Buffer.from(s, "utf8");
  return Buffer.concat([Buffer.from(`${b.length}:`), b]);
}

function makeTorrent(announce: string[], isPrivate = false): Buffer {
  const info = Buffer.concat([
    Buffer.from("d"),
    bstr("length"),
    Buffer.from("i1024e"),
    bstr("name"),
    bstr("test.bin"),
    bstr("piece length"),
    Buffer.from("i16384e"),
    bstr("pieces"),
    Buffer.from("20:"),
    Buffer.alloc(20, 7),
    ...(isPrivate ? [bstr("private"), Buffer.from("i1e")] : []),
    Buffer.from("e"),
  ]);
  const head: Buffer[] = [Buffer.from("d")];
  if (announce[0]) head.push(bstr("announce"), bstr(announce[0]));
  if (announce.length) {
    head.push(bstr("announce-list"), Buffer.from("l"));
    for (const url of announce) head.push(Buffer.from("l"), bstr(url), Buffer.from("e"));
    head.push(Buffer.from("e"));
  }
  return Buffer.concat([...head, bstr("info"), info, Buffer.from("e")]);
}

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-torrentfile-"));
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function write(name: string, data: Buffer): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, data);
  return file;
}

describe("magnetFromTorrentFile", () => {
  it("reads the info hash and name out of a .torrent", async () => {
    const file = await write("plain.torrent", makeTorrent([]));
    const parsed = await magnetFromTorrentFile(file);
    expect(parsed?.name).toBe("test.bin");
    expect(parsed?.infoHash).toMatch(/^[a-f0-9]{40}$/);
  });

  it("puts the torrent's own trackers in the magnet, ahead of the public ones", async () => {
    const own = "http://private.example.org/announce?pk=xyz";
    const file = await write("private.torrent", makeTorrent([own]));
    const parsed = await magnetFromTorrentFile(file);
    const mine = parsed!.magnet.indexOf(`&tr=${encodeURIComponent(own)}`);
    expect(mine).toBeGreaterThan(-1);
    expect(mine).toBeLessThan(
      parsed!.magnet.indexOf(encodeURIComponent("udp://tracker.opentrackr.org:1337/announce")),
    );
  });

  it("keeps one copy of a tracker the defaults already carry", async () => {
    const dupe = "udp://tracker.opentrackr.org:1337/announce";
    const file = await write("dupe.torrent", makeTorrent([dupe]));
    const parsed = await magnetFromTorrentFile(file);
    const hits = parsed!.magnet.split(`&tr=${encodeURIComponent(dupe)}`).length - 1;
    expect(hits).toBe(1);
  });

  it("returns null for a missing file, a directory, an empty file, and junk", async () => {
    expect(await magnetFromTorrentFile(path.join(dir, "nope.torrent"))).toBe(null);
    expect(await magnetFromTorrentFile(dir)).toBe(null);
    expect(await magnetFromTorrentFile(await write("empty.torrent", Buffer.alloc(0)))).toBe(null);
    expect(
      await magnetFromTorrentFile(await write("junk.torrent", Buffer.from("not a torrent"))),
    ).toBe(null);
  });

  it("refuses a file too large to be metadata rather than reading it in", async () => {
    const big = await write("big.torrent", Buffer.alloc(17 * 1024 * 1024));
    expect(await magnetFromTorrentFile(big)).toBe(null);
  });

  it("hands back the file's own bytes, for whoever adds it to keep", async () => {
    const data = makeTorrent([]);
    const parsed = await magnetFromTorrentFile(await write("kept.torrent", data));
    expect(Buffer.from(parsed!.torrentFile!).equals(data)).toBe(true);
    expect(parsed).not.toHaveProperty("private");
  });

  it("keeps the public trackers out of a private torrent's magnet", async () => {
    const own = "http://private.example.org/announce?pk=xyz";
    const parsed = await magnetFromTorrentBytes(new Uint8Array(makeTorrent([own], true)));
    expect(parsed!.private).toBe(true);
    expect(parsed!.magnet).toBe(
      `magnet:?xt=urn:btih:${parsed!.infoHash}&dn=test.bin&tr=${encodeURIComponent(own)}`,
    );
    // The flag is the torrent's own: the same file without it is another torrent.
    const open = await magnetFromTorrentBytes(new Uint8Array(makeTorrent([own])));
    expect(open!.infoHash).not.toBe(parsed!.infoHash);
    expect(open!.magnet).toContain("opentrackr");
  });
});

describe("readTorrentLink", () => {
  const HASH = "a".repeat(40);
  const torrent = makeTorrent(["http://own.example.org/announce"]);
  let server: http.Server;
  let base: string;
  let port: number;
  // Every request the server saw, as "host path".
  let seen: string[];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      seen.push(`${req.headers.host} ${url.pathname}`);
      const to = (location: string, status = 302): void => {
        res.writeHead(status, { Location: location }).end("moved");
      };
      switch (url.pathname) {
        case "/file":
          res.writeHead(200, { "Content-Type": "application/x-bittorrent" }).end(torrent);
          return;
        case "/magnet":
          to(`magnet:?xt=urn:btih:${HASH}&dn=From+A+Redirect`, 301);
          return;
        case "/dl/hop":
          to("../file?key=s3cret");
          return;
        case "/loop":
          to("/loop");
          return;
        case "/elsewhere":
          to("ftp://files.example.org/a.torrent");
          return;
        case "/page":
          // Twenty bytes on purpose: the length parse-torrent reads as a raw
          // info hash.
          res.writeHead(200, { "Content-Type": "text/html" }).end("<html>Sign in</html>");
          return;
        case "/twenty":
          res.writeHead(200).end("d" + "x".repeat(19));
          return;
        case "/big":
          res.writeHead(200).end(Buffer.alloc(17 * 1024 * 1024, 0x64));
          return;
        case "/silent":
          return; // never answered
        default:
          res.writeHead(403).end("no");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const fail = async (link: string, timeoutMs?: number): Promise<string> => {
    const e = await readTorrentLink(link, timeoutMs).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(Error);
    const { message, cause } = e as Error;
    expect(cause).toBeUndefined();
    // Neither the address nor anything in it is ever part of what is said.
    expect(message).not.toMatch(/s3cret|127\.0\.0\.1|localhost|http/);
    return message;
  };

  it("reads the .torrent the link answers with, in one request", async () => {
    seen = [];
    const parsed = await readTorrentLink(`${base}/file?key=s3cret`);
    expect(parsed).toMatchObject({ name: "test.bin" });
    expect(Buffer.from(parsed.torrentFile!).equals(torrent)).toBe(true);
    expect(parsed.magnet).toContain(encodeURIComponent("http://own.example.org/announce"));
    expect(seen).toEqual([`127.0.0.1:${port} /file`]);
  });

  it("takes a magnet the link passes on to", async () => {
    const parsed = await readTorrentLink(`${base}/magnet?key=s3cret`);
    expect(parsed).toEqual({
      infoHash: HASH,
      name: "From A Redirect",
      magnet: `magnet:?xt=urn:btih:${HASH}&dn=From+A+Redirect`,
    });
  });

  it("follows a relative hop to the file", async () => {
    seen = [];
    const parsed = await readTorrentLink(`${base}/dl/hop`);
    expect(parsed.name).toBe("test.bin");
    expect(seen.map((s) => s.split(" ")[1])).toEqual(["/dl/hop", "/file"]);
  });

  it("reaches localhost by its address while an interface is bound", async () => {
    seen = [];
    setBindAddress("127.0.0.1");
    try {
      await readTorrentLink(`http://localhost:${port}/file`);
    } finally {
      uninstallBindShim();
    }
    expect(seen).toEqual([`127.0.0.1:${port} /file`]);
  });

  it("says what went wrong without the address, and asks only once", async () => {
    seen = [];
    expect(await fail(`${base}/denied?key=s3cret`)).toBe("the torrent link returned 403");
    expect(seen).toHaveLength(1);
    expect(await fail(`${base}/page?key=s3cret`)).toBe("the torrent link did not lead to a torrent");
    expect(await fail(`${base}/twenty`)).toBe("the torrent link did not lead to a torrent");
    expect(await fail(`${base}/big?key=s3cret`)).toBe("the torrent link did not lead to a torrent");
    expect(await fail(`${base}/elsewhere?key=s3cret`)).toBe(
      "the torrent link did not lead to a torrent",
    );
    expect(await fail("not an address")).toBe("the torrent link did not answer");
  });

  it("stops following after five hops", async () => {
    seen = [];
    expect(await fail(`${base}/loop`)).toBe("the torrent link did not lead to a torrent");
    expect(seen).toHaveLength(6);
  });

  it("gives up on a link that never answers", async () => {
    expect(await fail(`${base}/silent?key=s3cret`, 300)).toBe(
      "the torrent link did not answer in 0.3s",
    );
  });
});

describe("readTorrentLink and a login in the address", () => {
  it("says so without the address, and asks nothing", async () => {
    await expect(readTorrentLink("https://user:hunter2@index.example/dl/1.torrent")).rejects.toThrow(
      /^the torrent link carries a login, which torlink does not send$/,
    );
  });
});
