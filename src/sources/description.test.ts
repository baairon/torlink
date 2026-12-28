import { beforeEach, describe, expect, it, vi } from "vitest";
import { plainDescription } from "./description";
import { yts } from "./yts";
import { tpbMovies } from "./piratebay";
import { fetchWordpressRss } from "./rss";
import { readFeed } from "./feed";
import { fetchResilient } from "../util/net";
import { dedupeResults } from "../ui/dedupe";
import type { TorrentResult } from "./types";

vi.mock("../util/net", async (importOriginal) => ({
  ...await importOriginal<typeof import("../util/net")>(),
  fetchResilient: vi.fn(),
}));
const request = vi.mocked(fetchResilient);
const HASH = "a".repeat(40);
const row: TorrentResult = {
  infoHash: HASH, name: "Example release", source: "tpb-movies", descriptionId: "7",
  seeders: 1, leechers: 0, sizeBytes: 1, magnet: `magnet:?xt=urn:btih:${HASH}`,
};
beforeEach(() => request.mockReset());

describe("plainDescription", () => {
  it("reads HTML, CDATA, numeric and named entities, preserving paragraphs", () => {
    expect(plainDescription('<![CDATA[<p>First &amp; second &#x1f600;</p><p>Next<br>line&nbsp;here</p>]]>'))
      .toBe("First & second 😀\nNext\nline here");
    expect(plainDescription("&lt;p&gt;Escaped &amp;quot;text&amp;quot;&lt;/p&gt;"))
      .toBe('Escaped "text"');
  });
  it("removes scripts, styles, attributes and terminal controls including encoded ones", () => {
    expect(plainDescription('<script>bad()</script><style>bad</style><a href="https://x/?key=secret">Safe</a>\u001b[31m text\u001b[0m&#27;[2J\u0007'))
      .toBe("Safe text");
    expect(plainDescription(undefined)).toBe("");
    expect(plainDescription("<p> </p>")).toBe("");
  });
  it("bounds large descriptions and marks truncation", () => {
    expect(plainDescription("x".repeat(200_000))).toBe("x".repeat(16_000) + "\n[Description truncated]");
  });
});

describe("source descriptions", () => {
  it("uses YTS prose already returned with each movie, without more requests", async () => {
    request.mockResolvedValueOnce(Response.json({ data: { movies: [{
      title: "Example", description_full: "<p>Full description.</p>", summary: "Short",
      torrents: [{ hash: HASH }, { hash: "b".repeat(40) }],
    }] } }));
    const rows = await yts.search("example");
    expect(rows.map((r) => r.description)).toEqual(["Full description.", "Full description."]);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("falls back to a YTS summary when its full description is empty", async () => {
    request.mockResolvedValueOnce(Response.json({ data: { movies: [{
      description_full: "<p> </p>", summary: "Summary", torrents: [{ hash: HASH }],
    }] } }));
    expect((await yts.search("example"))[0]?.description).toBe("Summary");
  });
  it("keeps full WordPress content instead of the short excerpt", async () => {
    request.mockResolvedValueOnce(new Response(`<rss><channel><item><title>Example</title>
      <description><![CDATA[<p>Excerpt</p>]]></description>
      <content:encoded><![CDATA[<p>Full release notes</p><a href="magnet:?xt=urn:btih:${HASH}">Magnet</a>]]></content:encoded>
      </item></channel></rss>`));
    const rows = await fetchWordpressRss("https://example.invalid", "fitgirl", "");
    expect(rows[0]?.description).toBe("Full release notes\nMagnet");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("reads custom RSS and Atom prose without exposing link attributes", () => {
    for (const [entry, field] of [["item", "description"], ["entry", "summary"]]) {
      const xml = `<rss><${entry}><title>Example</title><link>magnet:?xt=urn:btih:${HASH}</link>
        <${field}><![CDATA[<p>Release notes</p><a href="https://x/?key=secret">Read more</a>]]></${field}>
        </${entry}></rss>`;
      expect(readFeed(xml, "custom:test").results[0]?.description).toBe("Release notes\nRead more");
    }
  });
  it("fetches TPB prose only on request, checking identity and passing cancellation", async () => {
    request.mockResolvedValueOnce(Response.json([{ id: "7", info_hash: HASH, category: "201" }]));
    const rows = await tpbMovies.search("example");
    expect(request).toHaveBeenCalledTimes(1);
    expect(rows[0]?.descriptionId).toBe("7");
    request.mockResolvedValueOnce(Response.json({ info_hash: HASH, descr: "<p>Uploader notes</p>" }));
    const signal = new AbortController().signal;
    expect(await tpbMovies.getDescription!(rows[0]!, { signal })).toBe("Uploader notes");
    expect(request).toHaveBeenLastCalledWith("https://apibay.org/t.php?id=7", expect.objectContaining({ signal }));
    request.mockResolvedValueOnce(Response.json({ info_hash: "b".repeat(40), descr: "Wrong torrent" }));
    expect(await tpbMovies.getDescription!(row)).toBeUndefined();
  });
  it("does not request missing or malformed TPB identifiers", async () => {
    expect(await tpbMovies.getDescription!({ ...row, descriptionId: undefined })).toBeUndefined();
    expect(await tpbMovies.getDescription!({ ...row, descriptionId: "7&foo=bar" })).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
  it("inherits duplicate prose while keeping the winner's source and lookup id together", () => {
    const winning = { ...row, source: "eztv", seeders: 100, descriptionId: undefined };
    expect(dedupeResults([{ ...row, description: "Release notes" }, winning])[0])
      .toMatchObject({ source: "eztv", descriptionId: undefined, description: "Release notes" });
    expect(dedupeResults([{ ...row, description: "Other notes" }, { ...winning, description: "Winner notes" }])[0]?.description)
      .toBe("Winner notes");
  });
});
