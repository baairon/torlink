import { beforeEach, describe, expect, it, vi } from "vitest";
import { feedReportOf, feedSource, readFeed } from "./feed";
import { fetchResilient, HttpError } from "../util/net";

vi.mock("../util/net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../util/net")>();
  return { ...actual, fetchResilient: vi.fn() };
});

const mockFetch = vi.mocked(fetchResilient);

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const rss = (...items: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Index</title>${items.join("")}</channel></rss>`;

// The same torrent facts in the spellings real feeds use. None of them is
// named in feed.ts; each is only a different shape of the same fields.

// Name and value pairs, with the magnet as link and enclosure.
const pairsMagnet = `<item>
  <title>Alpha Release 1080p</title>
  <pubDate>Sat, 11 Apr 2026 21:34:00 -0600</pubDate>
  <size>388895872</size>
  <link>magnet:?xt=urn:btih:${A}&amp;dn=Alpha+Release&amp;tr=udp:%2F%2Ft.example:1337</link>
  <enclosure url="magnet:?xt=urn:btih:${A}&amp;dn=Alpha+Release&amp;tr=udp:%2F%2Ft.example:1337" length="388895872" type="application/x-bittorrent" />
  <x:attr name="seeders" value="120" />
  <x:attr name="peers" value="150" />
  <x:attr name="infohash" value="${A}" />
  <x:attr name="minimumratio" value="1" />
  <x:attr name="minimumseedtime" value="172800" />
</item>`;

// Name and value pairs, a .torrent link, and the hash as a pair.
const pairsHash = `<item>
  <title>Beta Release</title>
  <link>https://tracker.example/download.php?torrent=7&amp;passkey=s3cret</link>
  <enclosure url="https://tracker.example/download.php?torrent=7&amp;passkey=s3cret" length="0" type="application/x-bittorrent" />
  <x:attr name="size" value="316477946" />
  <x:attr name="seeders" value="7" />
  <x:attr name="peers" value="7" />
  <x:attr name="infohash" value="${B}" />
</item>`;

// Namespaced elements, a human size, and the hash as an element.
const elements = `<item>
  <title>Gamma Episode 06</title>
  <link>https://index.example/download/1.torrent</link>
  <pubDate>Fri, 02 Oct 2026 03:05:48 -0000</pubDate>
  <n:seeders>38</n:seeders>
  <n:leechers>4</n:leechers>
  <n:infoHash>${C}</n:infoHash>
  <n:size>1.5 GiB</n:size>
  <description><![CDATA[<a href="https://index.example/view/1">#1 | Gamma</a> | <title>not the title</title>]]></description>
</item>`;

// Its .torrent file as a typed enclosure, and nothing that identifies the
// torrent: no magnet, no hash.
const linkOnly = `<item>
  <title>Delta Release</title>
  <link>https://proxy.example/dl/site/?apikey=s3cret&amp;path=abc</link>
  <enclosure url="https://proxy.example/dl/site/?apikey=s3cret&amp;path=abc" length="2538463390" type="application/x-bittorrent" />
  <x:attr name="seeders" value="9" />
</item>`;

// A link to a page: nothing to add the row by.
const pageOnly = `<item>
  <title>Zeta Release</title>
  <link>https://index.example/view/9?name=zeta.torrent</link>
  <enclosure url="https://index.example/cover/9.jpg" length="1024" type="image/jpeg" />
  <x:attr name="seeders" value="3" />
</item>`;

describe("readFeed", () => {
  it("reads name and value pairs, and works leechers out of peers", () => {
    const { results } = readFeed(rss(pairsMagnet), "custom:mine");
    expect(results).toEqual([
      {
        infoHash: A,
        name: "Alpha Release 1080p",
        sizeBytes: 388895872,
        seeders: 120,
        leechers: 30,
        source: "custom:mine",
        magnet: `magnet:?xt=urn:btih:${A}&dn=Alpha+Release&tr=udp:%2F%2Ft.example:1337`,
        added: Date.parse("Sat, 11 Apr 2026 21:34:00 -0600") / 1000,
        healthKnown: true,
      },
    ]);
  });

  it("builds the magnet from a hash when the row has nothing else", () => {
    const bare = `<item><title>Beta Release</title><x:attr name="infohash" value="${B}" /></item>`;
    const [row] = readFeed(rss(bare), "custom:mine").results;
    expect(row!.magnet).toContain(`magnet:?xt=urn:btih:${B}&dn=Beta%20Release`);
    expect(row).not.toHaveProperty("link");
  });

  it("adds a row through its .torrent file, not a magnet built from its hash", () => {
    const [row] = readFeed(rss(pairsHash), "custom:mine").results;
    expect(row).toMatchObject({
      infoHash: B,
      sizeBytes: 316477946,
      seeders: 7,
      leechers: 0,
      magnet: "",
      link: "https://tracker.example/download.php?torrent=7&passkey=s3cret",
    });
  });

  it("keeps a row that only attaches its .torrent, under a key no info hash can be", () => {
    const { results, read, skipped } = readFeed(rss(linkOnly), "custom:mine");
    expect({ read, skipped }).toEqual({ read: 1, skipped: 0 });
    expect(results[0]).toMatchObject({
      name: "Delta Release",
      seeders: 9,
      magnet: "",
      link: "https://proxy.example/dl/site/?apikey=s3cret&path=abc",
    });
    expect(results[0]!.infoHash).toMatch(/^link:[a-f0-9]{16}$/);
    expect(results[0]!.infoHash).not.toContain("s3cret");
    // The same address is the same row, another address another.
    const other = linkOnly.replaceAll("path=abc", "path=xyz");
    const twice = readFeed(rss(linkOnly, other, linkOnly), "custom:mine");
    expect(twice.results).toHaveLength(2);
    expect(twice.results[1]!.infoHash).not.toBe(results[0]!.infoHash);
  });

  it("takes a link ending in .torrent, and an Atom enclosure typed as a torrent", () => {
    const plain = `<item><title>One</title><link>https://index.example/dl/1.torrent?k=v</link></item>`;
    const atom = `<entry><title>Two</title>
      <link href="https://forum.example/viewtopic.php?t=2"/>
      <link rel="enclosure" type="application/x-bittorrent" href="https://forum.example/dl.php?t=2"/>
    </entry>`;
    const { results } = readFeed(`<feed>${plain}${atom}</feed>`, "custom:mine");
    expect(results.map((r) => r.link)).toEqual([
      "https://index.example/dl/1.torrent?k=v",
      "https://forum.example/dl.php?t=2",
    ]);
  });

  it("prefers the row's own magnet to its .torrent file", () => {
    const both = `<item><title>Both</title>
      <link>magnet:?xt=urn:btih:${A}</link>
      <enclosure url="https://index.example/dl/1.torrent" type="application/x-bittorrent" />
    </item>`;
    const [row] = readFeed(rss(both), "custom:mine").results;
    expect(row).toMatchObject({ infoHash: A, magnet: `magnet:?xt=urn:btih:${A}` });
    expect(row).not.toHaveProperty("link");
  });

  it("reads namespaced elements, a human size, and keeps markup in CDATA as text", () => {
    const [row] = readFeed(rss(elements), "custom:mine").results;
    expect(row).toMatchObject({
      infoHash: C,
      name: "Gamma Episode 06",
      sizeBytes: Math.round(1.5 * 1024 ** 3),
      seeders: 38,
      leechers: 4,
      healthKnown: true,
    });
  });

  it("finds a magnet in a description, escaped or in CDATA, and normalizes its hash", () => {
    const upper = A.toUpperCase();
    const escaped = `<item><title>One</title><description>&lt;a href=&quot;magnet:?xt=urn:btih:${upper}&amp;amp;dn=One&quot;&gt;get&lt;/a&gt;</description></item>`;
    const cdata = `<item><title>Two</title><content:encoded><![CDATA[<a href="magnet:?xt=urn:btih:${B}&#038;dn=Two">get</a>]]></content:encoded></item>`;
    const { results } = readFeed(rss(escaped, cdata), "custom:mine");
    expect(results.map((r) => [r.infoHash, r.magnet])).toEqual([
      [A, `magnet:?xt=urn:btih:${upper}&dn=One`],
      [B, `magnet:?xt=urn:btih:${B}&dn=Two`],
    ]);
  });

  it("reads an Atom entry whose magnet is a link attribute", () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Forum</title><entry>
      <title>Epsilon [2017, BDRemux 1080p]</title>
      <author><name>someone</name></author>
      <link href="https://forum.example/viewtopic.php?t=1"/>
      <link rel="enclosure" href="magnet:?xt=urn:btih:${A}&amp;tr=http%3A%2F%2Fbt.example%2Fann" type="application/x-bittorrent"/>
      <updated>2026-12-03T20:33:27+00:00</updated>
    </entry></feed>`;
    const { results } = readFeed(atom, "custom:mine");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      infoHash: A,
      name: "Epsilon [2017, BDRemux 1080p]",
      added: Date.parse("2026-12-03T20:33:27+00:00") / 1000,
    });
  });

  it("leaves a row with no counts unknown instead of dead", () => {
    const bare = `<item><title>Bare</title><link>magnet:?xt=urn:btih:${A}&amp;xl=2048</link></item>`;
    const [row] = readFeed(rss(bare), "custom:mine").results;
    expect(row).toMatchObject({ seeders: 0, leechers: 0, sizeBytes: 2048 });
    expect(row).not.toHaveProperty("healthKnown");
    expect(row).not.toHaveProperty("added");
  });

  it("drops and counts a row it cannot identify, and never reads a seed time as seeders", () => {
    const feed = readFeed(rss(pageOnly, pairsMagnet, pairsMagnet), "custom:mine");
    expect(feed).toMatchObject({ isFeed: true, read: 3, skipped: 1 });
    expect(feed.results).toHaveLength(1);
    expect(feed.results[0]!.seeders).toBe(120);
  });

  it("orders by seeders and keeps the feed's order among rows without counts", () => {
    const bare = (hash: string): string =>
      `<item><title>${hash[0]}</title><link>magnet:?xt=urn:btih:${hash}</link></item>`;
    const { results } = readFeed(rss(bare(B), bare(C), pairsMagnet), "custom:mine");
    expect(results.map((r) => r.infoHash)).toEqual([A, B, C]);
  });

  it("tells an empty feed from a document that is not a feed", () => {
    expect(readFeed(rss(), "custom:mine")).toMatchObject({ isFeed: true, read: 0 });
    expect(readFeed("<html><body>Sign in</body></html>", "custom:mine").isFeed).toBe(false);
  });
});

describe("feedSource", () => {
  const mine = feedSource({
    id: "custom:mine",
    label: "mine",
    url: "https://proxy.example/api?q={query}&cat=2000&key=s3cret",
    groups: ["Movies"],
  });

  const answer = (body: string, status = 200): Response => new Response(body, { status });

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("fills the query into the url, encoded, and sends the rest as written", async () => {
    mockFetch.mockResolvedValueOnce(answer(rss(pairsMagnet, linkOnly, pageOnly)));
    const results = await mine.search(" tom & jerry ");
    expect(mockFetch.mock.calls[0]![0]).toBe(
      "https://proxy.example/api?q=tom%20%26%20jerry&cat=2000&key=s3cret",
    );
    expect(results).toHaveLength(2);
    expect(feedReportOf(results)).toEqual({ read: 3, skipped: 1 });
    // One request for the search: no row's .torrent is fetched to list it.
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("never quotes its url in an error", async () => {
    const failures: (() => void)[] = [
      () => mockFetch.mockResolvedValueOnce(answer("", 403)),
      () =>
        mockFetch.mockRejectedValueOnce(
          new HttpError(503, "Request to https://proxy.example/api?key=s3cret failed (HTTP 503)."),
        ),
      () =>
        mockFetch.mockRejectedValueOnce(
          new TypeError("Failed to parse URL from https://proxy.example/api?key=s3cret"),
        ),
    ];
    const messages: string[] = [];
    for (const fail of failures) {
      fail();
      const e = await mine.search("x").catch((err: unknown) => err);
      expect(e).toBeInstanceOf(HttpError);
      messages.push(`${(e as HttpError).status} ${(e as HttpError).message}`);
    }
    expect(messages).toEqual(["403 mine returned 403", "503 mine returned 503", "0 mine did not answer"]);
  });

  it("fails on a document that is not a feed, with what the document says", async () => {
    mockFetch.mockResolvedValueOnce(
      answer('<?xml version="1.0" encoding="UTF-8"?><error code="100" description="Incorrect user credentials"/>'),
    );
    await expect(mine.search("x")).rejects.toThrow(
      "mine did not answer with a feed: Incorrect user credentials",
    );
  });

  it("takes out of that anything the document repeats from the request's query", async () => {
    mockFetch.mockResolvedValueOnce(answer('<error code="100" description="No access for key s3cret"/>'));
    const e = (await mine.search("x").catch((err: unknown) => err)) as HttpError;
    expect(e.message).toBe("mine did not answer with a feed: No access for key …");
  });

  it("fails on an answer too large to be a page of rows", async () => {
    mockFetch.mockResolvedValueOnce(answer("x".repeat(8 * 1024 * 1024 + 1)));
    await expect(mine.search("x")).rejects.toThrow("mine answered with more than 8 MB");
  });

  it("takes a key carried in the path out of what the document says, too", async () => {
    const keyed = feedSource({
      id: "custom:keyed",
      label: "keyed",
      url: "https://proxy.example/0123456789abcdef0123/api?q={query}",
      groups: [],
    });
    mockFetch.mockResolvedValueOnce(answer('<error description="Unknown key 0123456789abcdef0123"/>'));
    const e = (await keyed.search("x").catch((err: unknown) => err)) as HttpError;
    expect(e.message).toBe("keyed did not answer with a feed: Unknown key …");
  });

  it("reads a row's .torrent address against the address it asked", async () => {
    mockFetch.mockResolvedValueOnce(
      answer(rss('<item><title>Rel</title><enclosure url="/dl/2.torrent" type="application/x-bittorrent" /></item>')),
    );
    expect((await mine.search("x"))[0]!.link).toBe("https://proxy.example/dl/2.torrent");
  });

  it("reads a feed in the encoding it or its server declares, and UTF-8 whatever is declared", async () => {
    // "Привет" as windows-1251 writes it.
    const name = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
    const feed = (prolog: string, title: Buffer): Buffer =>
      Buffer.concat([
        Buffer.from(`${prolog}<rss><channel><item><title>`),
        title,
        Buffer.from(`</title><link>magnet:?xt=urn:btih:${A}</link></item></channel></rss>`),
      ]);
    const said = (body: Buffer, type: string): Response =>
      new Response(new Uint8Array(body), { headers: { "content-type": type } });
    const answers = [
      said(feed('<?xml version="1.0" encoding="windows-1251"?>', name), "application/rss+xml"),
      said(feed('<?xml version="1.0"?>', name), 'text/xml; charset="windows-1251"'),
      said(feed('<?xml version="1.0"?>', Buffer.from("Привет")), "text/xml; charset=iso-8859-1"),
    ];
    for (const [i, res] of answers.entries()) {
      mockFetch.mockResolvedValueOnce(res);
      expect((await mine.search(`q${i}`))[0]!.name).toBe("Привет");
    }
  });

  it("fails when every row had to be dropped, so it never looks like no matches", async () => {
    mockFetch.mockResolvedValueOnce(answer(rss(pageOnly, pageOnly)));
    await expect(mine.search("x")).rejects.toThrow(
      "mine answered with 2 rows, none with a magnet link, a .torrent file or an info hash",
    );
  });

  it("answers an empty feed with no results", async () => {
    mockFetch.mockResolvedValueOnce(answer(rss()));
    expect(await mine.search("x")).toEqual([]);
  });

  it("lets the caller's own cancel through", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    mockFetch.mockRejectedValueOnce(new HttpError(0, "aborted"));
    await expect(mine.search("x", { signal: ctrl.signal })).rejects.toThrow("aborted");
  });
});

describe("readFeed on a document that is not well formed", () => {
  it("reads once through rows and sections that never close, however many", () => {
    const started = Date.now();
    expect(readFeed("<rss>" + "<item>".repeat(80_000), "custom:mine")).toMatchObject({ isFeed: true, read: 0 });
    expect(readFeed("<rss>" + "<item x".repeat(80_000), "custom:mine").read).toBe(0);
    const open = `<item><title>T</title><link>magnet:?xt=urn:btih:${A}</link>${"<![CDATA[".repeat(40_000)}</item>`;
    expect(readFeed(rss(open), "custom:mine").results.map((r) => r.infoHash)).toEqual([A]);
    // Each of these took seconds when every opening was read to the end.
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("still reads the rows that close, beside a kind of row that does not", () => {
    const whole = `<item><title>One</title><link>magnet:?xt=urn:btih:${A}</link></item>`;
    const feed = readFeed(rss(whole, "<entry><title>Never closed", whole.replace(A, B)), "custom:mine");
    expect(feed.results.map((r) => r.infoHash)).toEqual([A, B]);
  });

  it("takes a relative .torrent address only when it knows the feed's own, and no other scheme", () => {
    const row = (url: string): string =>
      rss(`<item><title>Row</title><enclosure url="${url}" type="application/x-bittorrent" /></item>`);
    const base = "https://index.example/api?q=x&key=s3cret";
    expect(readFeed(row("/dl/2.torrent?t=1"), "custom:mine", base).results[0]!.link).toBe(
      "https://index.example/dl/2.torrent?t=1",
    );
    expect(readFeed(row("/dl/2.torrent?t=1"), "custom:mine")).toMatchObject({ read: 1, skipped: 1 });
    expect(readFeed(row("ftp://index.example/2.torrent"), "custom:mine", base)).toMatchObject({ skipped: 1 });
  });
});
