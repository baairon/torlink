import { describe, expect, it, vi } from "vitest";
import { linkReader } from "./links";
import type { DownloadInput } from "./store";

const HASH = "a".repeat(40);
const LINK = "https://index.example/dl/1?key=s3cret";
const row = (over: Partial<DownloadInput> = {}): DownloadInput => ({
  id: "link:0123456789abcdef",
  name: "Alpha Release",
  magnet: "",
  source: "custom:mine",
  sizeBytes: 5,
  link: LINK,
  ...over,
});
const parsed = { infoHash: HASH, name: "from the file", magnet: `magnet:?xt=urn:btih:${HASH}` };

describe("linkReader", () => {
  it("hands back an input with no link as it is, without reading anything", async () => {
    const read = vi.fn();
    const plain = row({ link: undefined, id: HASH, magnet: parsed.magnet });
    expect(await linkReader(read).resolve(plain)).toBe(plain);
    expect(read).not.toHaveBeenCalled();
  });

  it("reads the row's .torrent, keeps it, and swaps in what the file says", async () => {
    const read = vi.fn(async () => ({ ...parsed, torrentFile: new Uint8Array([100]), private: true }));
    const keep = vi.fn(async () => ({ id: HASH, name: parsed.name, magnet: parsed.magnet, private: true }));
    const links = linkReader(read, keep);
    expect(await links.resolve(row())).toEqual({
      id: HASH,
      name: "Alpha Release",
      magnet: parsed.magnet,
      source: "custom:mine",
      sizeBytes: 5,
      private: true,
    });
    expect(read).toHaveBeenCalledWith(LINK);
    expect(keep).toHaveBeenCalledOnce();
    expect(links.failures()).toBeNull();
  });

  it("asks the site once for an address while its file is kept, and again once it is gone", async () => {
    const read = vi.fn(async () => parsed);
    let there = true;
    const links = linkReader(
      read,
      async (p) => ({ id: p.infoHash, name: p.name, magnet: p.magnet }),
      () => there,
    );
    await links.resolve(row());
    expect((await links.resolve(row({ name: "Again" })))!.id).toBe(HASH);
    expect(read).toHaveBeenCalledOnce();
    // Removing the torrent removes its file. The row is then read again, so
    // it never starts from a magnet.
    there = false;
    expect((await links.resolve(row()))!.id).toBe(HASH);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("words a failure for what the row was wanted for", async () => {
    const links = linkReader(async () => {
      throw new Error("the torrent link returned 404");
    });
    expect(await links.resolve(row())).toBeNull();
    expect(links.failures("export")).toBe(
      "Couldn't export Alpha Release: the torrent link returned 404",
    );
  });

  it("reads one link at a time", async () => {
    const release: (() => void)[] = [];
    const read = vi.fn(
      (link: string) =>
        new Promise<typeof parsed>((resolve) => release.push(() => resolve({ ...parsed, name: link }))),
    );
    const links = linkReader(read, async (p) => ({ id: p.name, name: p.name, magnet: p.magnet }));
    const first = links.resolve(row({ link: "https://index.example/dl/1" }));
    const second = links.resolve(row({ link: "https://index.example/dl/2" }));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    release[0]!();
    expect((await first)!.id).toBe("https://index.example/dl/1");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    release[1]!();
    expect((await second)!.id).toBe("https://index.example/dl/2");
  });

  it("says why a link failed, once, only after every link asked for has been tried", async () => {
    const read = vi
      .fn<(link: string) => Promise<typeof parsed>>()
      .mockRejectedValueOnce(new Error("the torrent link returned 403"))
      .mockResolvedValueOnce(parsed);
    const links = linkReader(read, async (p) => ({ id: p.infoHash, name: p.name, magnet: p.magnet }));
    const bad = links.resolve(row());
    const good = links.resolve(row({ link: "https://index.example/dl/2", name: "Beta" }));
    expect(await bad).toBeNull();
    // The second is still being read: nothing is said yet.
    expect(links.failures()).toBeNull();
    expect((await good)!.id).toBe(HASH);
    const said = links.failures();
    expect(said).toBe("Couldn't add Alpha Release: the torrent link returned 403");
    expect(said).not.toContain("s3cret");
    expect(links.failures()).toBeNull();
  });

  it("counts several failures in one line, and tries a failed address again when asked", async () => {
    const read = vi
      .fn<(link: string) => Promise<typeof parsed>>()
      .mockRejectedValueOnce(new Error("the torrent link did not answer"))
      .mockRejectedValueOnce(new Error("the torrent link returned 403"))
      .mockResolvedValueOnce(parsed);
    const links = linkReader(read, async (p) => ({ id: p.infoHash, name: p.name, magnet: p.magnet }));
    await Promise.all([links.resolve(row()), links.resolve(row({ name: "Beta" }))]);
    expect(links.failures()).toBe(
      "Couldn't add 2 torrents. Alpha Release: the torrent link did not answer",
    );
    expect((await links.resolve(row()))!.id).toBe(HASH);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("linkReader and a row that names its torrent", () => {
  it("refuses a file that is some other torrent, before it is kept", async () => {
    const read = vi.fn(async () => parsed);
    const keep = vi.fn(async () => ({ id: HASH, name: parsed.name, magnet: parsed.magnet }));
    const links = linkReader(read, keep, () => true);
    // A row merged with another source's shows that source's name and hash.
    const borrowed = row({ id: "b".repeat(40), name: "Trusted Release", source: "fitgirl" });
    expect(await links.resolve(borrowed)).toBeNull();
    expect(keep).not.toHaveBeenCalled();
    expect(links.failures()).toBe("Couldn't add Trusted Release: its torrent file is a different torrent");

    expect((await links.resolve(row({ id: HASH.toUpperCase() })))!.id).toBe(HASH);
    expect(keep).toHaveBeenCalledOnce();
    // Known by now, and still held to what the next row says it is.
    expect(await links.resolve(borrowed)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
