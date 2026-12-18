import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  nnmclubMovies,
  nnmclubTv,
  nnmSearchBody,
  parseNnmPage,
  NNM_MOVIE_FORUMS,
  NNM_TV_FORUMS,
} from "./nnmclub";
import { fetchResilient, HttpError } from "../util/net";
import { LINK_KEY } from "./types";

vi.mock("../util/net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../util/net")>();
  return { ...actual, fetchResilient: vi.fn() };
});

const mockFetch = vi.mocked(fetchResilient);

// Invented rows in the markup the tracker search sends. The last cell's
// <u> stamp is a unix time; the size cell's <u> is the size in bytes.
const row = (over: {
  title: string;
  dl?: number;
  seeders?: number;
  leechers?: number;
  sizeBytes?: number;
  added?: number;
  cls?: string;
}): string => {
  const dlCell =
    over.dl === undefined
      ? `<td align="center">—</td>`
      : `<td align="center"><a href="download.php?id=${over.dl}" rel="nofollow" class="genmed">[ <b>DL</b> ]</a></td>`;
  return (
    `<tr class="${over.cls ?? "prow1"}">` +
    `<td align="center"><img src="https://nnmstatic.example/icon_minipost.gif" alt="1" title="1"></td>` +
    `<td align="center"><a class="gen" href="tracker.php?f=227">Some forum</a></td>` +
    `<td title="" class="genmed"><a class="genmed topictitle" href="viewtopic.php?t=424242"><b>${over.title}</b></a>` +
    `<span class="gensmall" title="free"><img src="https://nnmstatic.example/platinum.gif"></span></td>` +
    `<td align="center"><a class="genmed" href="tracker.php?pid=999">Wobble</a></td>` +
    dlCell +
    `<td align="center" title=" 1 MB/s " nowrap="nowrap" class="gensmall"><u>${over.sizeBytes ?? 1_250_000_000}</u> 1.16 GB</td>` +
    `<td align="center" title="Seeders" class="seedmed"><b>${over.seeders ?? 7}</b></td>` +
    `<td align="center" title="Leechers" class="leechmed"><b>${over.leechers ?? 2}</b></td>` +
    `<td align="center" title="12 downloads" class="gensmall">12</td>` +
    `<td align="center" nowrap="nowrap" title="registered" class="gensmall"><u>${over.added ?? 1738572000}</u> 03-02-2025<br>10:20</td>` +
    `</tr>`
  );
};

const ROW_A = row({
  title: "Brindleflop Zizzlewump (2025) WEB-DL 1080p | Glompsnorf",
  dl: 111,
  seeders: 14,
  leechers: 0,
  cls: "prow2",
});
const ROW_B = row({
  title: "Flimber&#039;wump &amp; Zibblezot (2026) WEB-DL 2160p",
  dl: 222,
  seeders: 3,
  leechers: 9,
  added: 1767225600,
});
const ROW_CYRILLIC = row({
  title: "Шлёпобряк / Flimberwump Zibblezot (2026) WEB-DL 1080p",
  dl: 333,
  seeders: 5,
  leechers: 1,
});
const ROW_NO_DL = row({ title: "Wibble Flumph (2026)", dl: undefined });

const page = (rows: string[]): string =>
  `<table width="100%" cellspacing="0" cellpadding="0" border="0" class="forumline tablesorter"><tbody>${rows.join("")}</tbody></table>`;

const okPage = (html: string): Response =>
  new Response(new TextEncoder().encode(html), {
    status: 200,
    headers: { "content-type": "text/html; charset=windows-1251" },
  });

const failed = (status: number): Response => new Response(null, { status });

type Reply = Response | Error;

function serve(info: () => Reply, mirror: () => Reply = info): void {
  mockFetch.mockImplementation(async (url) => {
    const reply = new URL(String(url)).host === "nnmclub.to" ? info() : mirror();
    if (reply instanceof Error) throw reply;
    return reply;
  });
}

const askedUrls = (): string[] => mockFetch.mock.calls.map(([url]) => String(url));

const askedBody = (call = 0): URLSearchParams =>
  new URLSearchParams(String(mockFetch.mock.calls[call]![1]?.body ?? ""));

beforeEach(() => {
  mockFetch.mockReset();
});

describe("parseNnmPage", () => {
  it("reads title, size, swarm counts, date and the row's own .torrent link", () => {
    const [r] = parseNnmPage(page([ROW_A]), "nnmclub.to", "nnmclub-movies");
    expect(r).toMatchObject({
      name: "Brindleflop Zizzlewump (2025) WEB-DL 1080p | Glompsnorf",
      sizeBytes: 1_250_000_000,
      seeders: 14,
      leechers: 0,
      source: "nnmclub-movies",
      magnet: "",
      added: 1738572000,
      link: "https://nnmclub.to/forum/download.php?id=111",
    });
    // No hash is published with the row: its identity is a digest of the
    // link, under torlink's own key prefix.
    expect(r!.infoHash.startsWith(LINK_KEY)).toBe(true);
    expect(r!.infoHash).toHaveLength(LINK_KEY.length + 16);
  });

  it("decodes the entities a title carries", () => {
    const [r] = parseNnmPage(page([ROW_B]), "nnmclub.to", "nnmclub-tv");
    expect(r!.name).toBe("Flimber'wump & Zibblezot (2026) WEB-DL 2160p");
    expect(r!.source).toBe("nnmclub-tv");
  });

  it("keeps a Cyrillic title as it is written", () => {
    const [r] = parseNnmPage(page([ROW_CYRILLIC]), "nnmclub.to", "nnmclub-movies");
    expect(r!.name).toBe("Шлёпобряк / Flimberwump Zibblezot (2026) WEB-DL 1080p");
  });

  it("drops rows with no download link and keeps one row per link", () => {
    const out = parseNnmPage(page([ROW_NO_DL, ROW_A, ROW_A]), "nnmclub.to", "nnmclub-movies");
    expect(out.map((r) => r.name)).toEqual([
      "Brindleflop Zizzlewump (2025) WEB-DL 1080p | Glompsnorf",
    ]);
  });

  it("reads an empty results table as no matches", () => {
    expect(parseNnmPage(page([]), "nnmclub.to", "nnmclub-movies")).toEqual([]);
  });
});

describe("nnmSearchBody", () => {
  it("asks the chosen forums, best seeders first, free torrents only", () => {
    const body = nnmSearchBody("  flimberwump  ", [227, 1296]);
    expect(body.getAll("f[]")).toEqual(["227", "1296"]);
    expect(body.get("nm")).toBe("flimberwump");
    expect(body.get("o")).toBe("10");
    expect(body.get("s")).toBe("2");
    expect(body.get("sds")).toBe("4");
  });

  it("orders the empty-query browse newest first", () => {
    const body = nnmSearchBody("  ", [768]);
    expect(body.get("nm")).toBe("");
    expect(body.get("o")).toBe("1");
  });
});

describe("forum lists", () => {
  it("keep Movies and TV disjoint, with anime and games forums in neither", () => {
    const movies = new Set(NNM_MOVIE_FORUMS);
    expect(NNM_TV_FORUMS.some((f) => movies.has(f))).toBe(false);
    expect(new Set(NNM_MOVIE_FORUMS).size).toBe(NNM_MOVIE_FORUMS.length);
    expect(new Set(NNM_TV_FORUMS).size).toBe(NNM_TV_FORUMS.length);
    // A foreign-films forum, a foreign-series forum, and forums that belong
    // to dedicated sources (anime 621, games 413).
    expect(movies.has(227)).toBe(true);
    expect(NNM_TV_FORUMS.includes(768)).toBe(true);
    expect(movies.has(621)).toBe(false);
    expect(NNM_TV_FORUMS.includes(621)).toBe(false);
    expect(movies.has(413)).toBe(false);
    expect(NNM_TV_FORUMS.includes(413)).toBe(false);
  });
});

describe("nnmclub sources", () => {
  it("split by sidebar group, like RuTor", () => {
    expect(nnmclubMovies.id).toBe("nnmclub-movies");
    expect(nnmclubMovies.label).toBe("NNMClub");
    expect(nnmclubMovies.groups).toEqual(["Movies"]);
    expect(nnmclubMovies.reportsHealth).toBe(true);

    expect(nnmclubTv.id).toBe("nnmclub-tv");
    expect(nnmclubTv.label).toBe("NNMClub");
    expect(nnmclubTv.groups).toEqual(["TV"]);
    expect(nnmclubTv.reportsHealth).toBe(true);
  });

  it("POSTs the Movies forums to the first host and tags rows nnmclub-movies", async () => {
    serve(() => okPage(page([ROW_A, ROW_B])));
    const results = await nnmclubMovies.search("flimberwump");
    expect(results.map((r) => r.source)).toEqual(["nnmclub-movies", "nnmclub-movies"]);
    expect(askedUrls()).toEqual(["https://nnmclub.to/forum/tracker.php"]);
    const body = askedBody();
    expect(body.getAll("f[]").map(Number)).toEqual([...NNM_MOVIE_FORUMS]);
    expect(body.get("nm")).toBe("flimberwump");
    expect(body.get("sds")).toBe("4");
  });

  it("POSTs the TV forums for an empty query, newest first", async () => {
    serve(() => okPage(page([ROW_A])));
    expect(await nnmclubTv.search("")).toHaveLength(1);
    const body = askedBody();
    expect(body.getAll("f[]").map(Number)).toEqual([...NNM_TV_FORUMS]);
    expect(body.get("nm")).toBe("");
    expect(body.get("o")).toBe("1");
  });

  it("moves on to the mirror when the first host does not answer", async () => {
    serve(
      () => new TypeError("fetch failed"),
      () => okPage(page([ROW_B])),
    );
    const results = await nnmclubTv.search("flimberwump");
    expect(results.map((r) => r.source)).toEqual(["nnmclub-tv"]);
    expect(results[0]!.link).toBe("https://nnm-club.me/forum/download.php?id=222");
    expect(askedUrls().some((u) => u.startsWith("https://nnm-club.me/"))).toBe(true);
  });

  it("moves on to the mirror when a host answers with a status that is not ok", async () => {
    serve(
      () => failed(404),
      () => okPage(page([ROW_B])),
    );
    expect(await nnmclubMovies.search("flimberwump")).toHaveLength(1);
    expect(askedUrls()).toHaveLength(2);
  });

  it("moves on to the mirror when the page has no results table", async () => {
    serve(
      () => okPage("<html><title>maintenance</title></html>"),
      () => okPage(page([ROW_B])),
    );
    expect(await nnmclubMovies.search("flimberwump")).toHaveLength(1);
  });

  it("moves on to the mirror when the table has rows but none can be read", async () => {
    serve(
      () => okPage(page([ROW_NO_DL])),
      () => okPage(page([ROW_B])),
    );
    expect(await nnmclubMovies.search("flimberwump")).toHaveLength(1);
  });

  it("reports the last host's status when no host answers", async () => {
    serve(
      () => failed(403),
      () => failed(404),
    );
    await expect(nnmclubMovies.search("flimberwump")).rejects.toThrow("NNMClub returned 404");
  });

  it("says so when no host answers with a results page", async () => {
    serve(() => okPage("<html><title>maintenance</title></html>"));
    await expect(nnmclubMovies.search("flimberwump")).rejects.toThrow(
      "did not answer with a results page",
    );
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("says so when no host answers with a usable row", async () => {
    serve(() => okPage(page([ROW_NO_DL])));
    await expect(nnmclubMovies.search("flimberwump")).rejects.toThrow("no usable rows");
  });

  it("reads a search with no matches as an empty list", async () => {
    serve(() => okPage(page([])));
    expect(await nnmclubTv.search("zzqqxxwwv")).toEqual([]);
    expect(askedUrls()).toEqual(["https://nnmclub.to/forum/tracker.php"]);
  });

  it("passes the caller's cancel through without trying the mirror", async () => {
    const ctrl = new AbortController();
    serve(() => {
      ctrl.abort();
      return new Error("aborted");
    });
    await expect(nnmclubMovies.search("flimberwump", { signal: ctrl.signal })).rejects.toThrow(
      "aborted",
    );
    expect(askedUrls().every((u) => u.startsWith("https://nnmclub.to/"))).toBe(true);
  });

  it("passes an HttpError through untouched", async () => {
    const boom = new HttpError(503, "NNMClub returned 503");
    mockFetch.mockRejectedValue(boom);
    await expect(nnmclubMovies.search("flimberwump")).rejects.toBe(boom);
  });
});
