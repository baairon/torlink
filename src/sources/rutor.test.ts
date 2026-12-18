import { describe, it, expect, vi, beforeEach } from "vitest";
import { rutorMovies, rutorTv, parseRutorPage, rutorPath, RUTOR_CATEGORIES } from "./rutor";
import { fetchResilient, HttpError } from "../util/net";

vi.mock("../util/net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../util/net")>();
  return { ...actual, fetchResilient: vi.fn() };
});

const mockFetch = vi.mocked(fetchResilient);

// Invented rows in the markup the site sends, so the reading is tested without
// quoting a real release. Two layouts are drawn: a row with comments has five
// cells (the count sits between the title and the size), one without has four
// and the title cell spans two. The header row carries no magnet.
const TRACKERS = "&dn=rutor.info&tr=udp://opentor.net:6969&tr=http://retracker.local/announce";

const HASH_A = "ab".repeat(20);
const HASH_B = "cd".repeat(20);
const HASH_C = "ef01".repeat(10);
const HASH_D = "2345".repeat(10);

const magnet = (hash: string): string => `magnet:?xt=urn:btih:${hash}${TRACKERS}`;

const DOWN = '<img src="//cdnbunny.org/i/d.gif" alt="D" />';
const MAG = '<img src="//cdnbunny.org/i/m.png" alt="M" />';
const UP = '<img src="//cdnbunny.org/t/arrowup.gif" alt="S" />';
const LEECH = '<img src="//cdnbunny.org/t/arrowdown.gif" alt="L" />';
const COMMENTS = '<img src="//cdnbunny.org/i/com.gif" alt="C" />';

const ROW_FOUR_CELL = `<tr class="gai"><td>03&nbsp;Фев&nbsp;25</td><td colspan = "2"><a class="downgif" href="//d.rutor.info/download/101">${DOWN}</a><a href="${magnet(HASH_A)}">${MAG}</a>
<a href="/torrent/101/brindleflop-zizzlewump-amd64-fevral-2025-pc">Brindleflop Zizzlewump [amd64] [февраль] (2025) PC </a></td>
<td align="right">1.25&nbsp;GB</td><td align="center"><span class="green">${UP}&nbsp;7</span>&nbsp;${LEECH}<span class="red">&nbsp;2</span></td></tr>`;

const ROW_FIVE_CELL = `<tr class="tum"><td>17&nbsp;Окт&nbsp;24</td><td ><a class="downgif" href="//d.rutor.info/download/202">${DOWN}</a><a href="${magnet(HASH_B)}">${MAG}</a>
<a href="/torrent/202/snozzlewhack-thimblewump-s02-2024-web-dl-1080p-glompsnorf">Snozzlewhack Thimblewump [S02] (2024) WEB-DL 1080p | Glompsnorf </a></td> <td align="right">3${COMMENTS}</td>
<td align="right">848.5&nbsp;MB</td><td align="center"><span class="green">${UP}&nbsp;14</span>&nbsp;${LEECH}<span class="red">&nbsp;0</span></td></tr>`;

const ROW_APOSTROPHE = `<tr class="gai"><td>29&nbsp;Май&nbsp;26</td><td ><a class="downgif" href="//d.rutor.info/download/303">${DOWN}</a><a href="${magnet(HASH_C)}">${MAG}</a>
<a href="/torrent/303/flimber-wump-zibblezot-2026-web-dl-2160p-4k">Flimber&#039;wump Zibblezot (2026) WEB-DL 2160p | 4K </a></td> <td align="right">12${COMMENTS}</td>
<td align="right">2.5&nbsp;GB</td><td align="center"><span class="green">${UP}&nbsp;0</span>&nbsp;${LEECH}<span class="red">&nbsp;5</span></td></tr>`;

const ROW_CYRILLIC = `<tr class="tum"><td>08&nbsp;Мар&nbsp;26</td><td colspan = "2"><a class="downgif" href="//d.rutor.info/download/404">${DOWN}</a><a href="${magnet(HASH_D)}">${MAG}</a>
<a href="/torrent/404/shlyopobryak-flimberwump-zibblezot-2026-web-dl-1080p-blip">Шлёпобряк / Flimberwump Zibblezot (2026) WEB-DL 1080p | Blip </a></td>
<td align="right">3.4&nbsp;GB</td><td align="center"><span class="green">${UP}&nbsp;3</span>&nbsp;${LEECH}<span class="red">&nbsp;9</span></td></tr>`;

// A row that offers only the .torrent download: nothing to add it by.
const ROW_NO_MAGNET = `<tr class="gai"><td>01&nbsp;Янв&nbsp;26</td><td colspan = "2"><a class="downgif" href="//d.rutor.info/download/505">${DOWN}</a>
<a href="/torrent/505/wibble-flumph">Wibble Flumph (2026) </a></td>
<td align="right">1.00&nbsp;GB</td><td align="center"><span class="green">${UP}&nbsp;9</span>&nbsp;${LEECH}<span class="red">&nbsp;1</span></td></tr>`;

// A magnet whose hash is not an info hash.
const ROW_BAD_MAGNET = `<tr class="tum"><td>01&nbsp;Янв&nbsp;26</td><td colspan = "2"><a href="magnet:?xt=urn:btih:notahash">${MAG}</a>
<a href="/torrent/606/snorfle-quibbleboot">Snorfle Quibbleboot (2026) </a></td>
<td align="right">1.00&nbsp;GB</td><td align="center"><span class="green">&nbsp;9</span>&nbsp;<span class="red">&nbsp;1</span></td></tr>`;

const HEADER = `<div id="index"><b>Найдено: </b> Результатов 6 (max. 2000)<table width="100%"><tr class="backgr"><td width="10px">Добавлен</td><td colspan="2">Название</td><td width="1px">Размер</td><td width="1px">Пиры</td></tr>`;
const page = (rows: string[]): string => `${HEADER}${rows.join("")}</table></div>`;

const okPage = (html: string): Response =>
  ({ ok: true, status: 200, text: async () => html }) as unknown as Response;

const failed = (status: number): Response => ({ ok: false, status, body: null }) as unknown as Response;

const MOVIE_ORDER = [1, 5, 12];
const TV_ORDER = [4, 16, 6];

const hostOf = (url: string): string => new URL(url).host;

type Reply = Response | Error;

function serve(info: (category: number) => Reply, mirror: (category: number) => Reply = info): void {
  mockFetch.mockImplementation(async (url) => {
    const value = String(url);
    const category = Number(new URL(value).pathname.split("/")[3]);
    const reply = hostOf(value) === "rutor.info" ? info(category) : mirror(category);
    if (reply instanceof Error) throw reply;
    return reply;
  });
}

const askedUrls = (): string[] => mockFetch.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  mockFetch.mockReset();
});

describe("parseRutorPage", () => {
  it("reads a four-cell row: title, size, swarm counts, date and the site's own magnet", () => {
    const [r] = parseRutorPage(page([ROW_FOUR_CELL]), "rutor-movies");
    expect(r).toEqual({
      infoHash: HASH_A,
      name: "Brindleflop Zizzlewump [amd64] [февраль] (2025) PC",
      sizeBytes: 1_250_000_000,
      seeders: 7,
      leechers: 2,
      source: "rutor-movies",
      magnet: magnet(HASH_A),
      added: Date.UTC(2025, 1, 3) / 1000,
    });
  });

  it("tags a row with the source it was read for", () => {
    const [r] = parseRutorPage(page([ROW_CYRILLIC]), "rutor-tv");
    expect(r!.source).toBe("rutor-tv");
  });

  it("reads a five-cell row, where a comment count sits before the size", () => {
    const [r] = parseRutorPage(page([ROW_FIVE_CELL]), "rutor-movies");
    expect(r).toMatchObject({
      infoHash: HASH_B,
      name: "Snozzlewhack Thimblewump [S02] (2024) WEB-DL 1080p | Glompsnorf",
      // 848.5 MB, not the three comments in the cell before it.
      sizeBytes: 848_500_000,
      seeders: 14,
      leechers: 0,
      added: Date.UTC(2024, 9, 17) / 1000,
    });
  });

  it("decodes the entity a title's apostrophe is escaped with", () => {
    const [r] = parseRutorPage(page([ROW_APOSTROPHE]), "rutor-tv");
    expect(r!.name).toBe("Flimber'wump Zibblezot (2026) WEB-DL 2160p | 4K");
    expect(r).toMatchObject({ sizeBytes: 2_500_000_000, seeders: 0, leechers: 5 });
  });

  it("keeps a Cyrillic title as it is written", () => {
    const [r] = parseRutorPage(page([ROW_CYRILLIC]), "rutor-tv");
    expect(r!.name).toBe("Шлёпобряк / Flimberwump Zibblezot (2026) WEB-DL 1080p | Blip");
    expect(r).toMatchObject({ sizeBytes: 3_400_000_000, seeders: 3, leechers: 9 });
  });

  it("drops rows without a usable magnet and keeps one row per info hash", () => {
    const out = parseRutorPage(
      page([ROW_NO_MAGNET, ROW_BAD_MAGNET, ROW_FOUR_CELL, ROW_FOUR_CELL]),
      "rutor-movies",
    );
    expect(out.map((r) => r.infoHash)).toEqual([HASH_A]);
  });

  it("reads an empty results table as no matches", () => {
    expect(parseRutorPage(page([]), "rutor-movies")).toEqual([]);
  });
});

describe("RUTOR_CATEGORIES", () => {
  it("maps the site's categories to English names", () => {
    expect(Object.fromEntries(RUTOR_CATEGORIES.map((c) => [c.id, c.name]))).toEqual({
      0: "All",
      1: "Foreign films",
      5: "Domestic films",
      12: "Documentaries",
      4: "Foreign TV series",
      16: "Domestic TV series",
      6: "TV",
      7: "Animation",
      10: "Anime",
      2: "Music",
      8: "Games",
      9: "Software",
      13: "Sports & Health",
      15: "Humor",
      14: "Home & Living",
      11: "Books",
      3: "Other",
      17: "Foreign releases",
    });
  });

  it("maps only sidebar categories to sidebar groups", () => {
    const grouped = RUTOR_CATEGORIES.filter((c) => c.group !== null);
    expect(grouped.map(({ id, group }) => ({ id, group }))).toEqual([
      { id: 1, group: "Movies" },
      { id: 5, group: "Movies" },
      { id: 12, group: "Movies" },
      { id: 4, group: "TV" },
      { id: 16, group: "TV" },
      { id: 6, group: "TV" },
      { id: 10, group: "Anime" },
      { id: 8, group: "Games" },
    ]);
  });

  it("keeps Software mapped to no group until the sidebar gains one", () => {
    expect(RUTOR_CATEGORIES.find((c) => c.name === "Software")).toEqual({
      id: 9,
      name: "Software",
      group: null,
    });
  });
});

describe("rutorPath", () => {
  it("asks the chosen category for every word of the query in the title, best swarm first", () => {
    expect(rutorPath("flimberwump 9.87", 1)).toBe("/search/0/1/100/2/flimberwump%209.87/");
  });

  it("percent-encodes a Cyrillic query as UTF-8", () => {
    expect(rutorPath("Шлёпобряк", 5)).toBe(`/search/0/5/100/2/${encodeURIComponent("Шлёпобряк")}/`);
  });

  it("gives a slash or an ampersand the role of a word separator, as the site does", () => {
    expect(rutorPath("zibble & wobble", 4)).toBe("/search/0/4/100/2/zibble%20wobble/");
    expect(rutorPath("snorfle & flump", 4)).toBe("/search/0/4/100/2/snorfle%20flump/");
    expect(rutorPath("glompsnorf/thimblewump", 4)).toBe("/search/0/4/100/2/glompsnorf%20thimblewump/");
  });

  it("browses the newest rows of the chosen category for an empty query", () => {
    expect(rutorPath("", 12)).toBe("/browse/0/12/0/0");
    expect(rutorPath("  ", 12)).toBe("/browse/0/12/0/0");
  });
});

describe("rutor sources", () => {
  it("split by sidebar group, like The Pirate Bay", () => {
    expect(rutorMovies.id).toBe("rutor-movies");
    expect(rutorMovies.label).toBe("RuTor");
    expect(rutorMovies.groups).toEqual(["Movies"]);
    expect(rutorMovies.reportsHealth).toBe(true);

    expect(rutorTv.id).toBe("rutor-tv");
    expect(rutorTv.label).toBe("RuTor");
    expect(rutorTv.groups).toEqual(["TV"]);
    expect(rutorTv.reportsHealth).toBe(true);
  });

  it("asks the first host for each Movies category and tags its rows rutor-movies", async () => {
    serve(() => okPage(page([ROW_FOUR_CELL, ROW_FIVE_CELL])));
    const results = await rutorMovies.search("flimberwump");
    // Duplicate rows across categories collapse, and the best swarm comes first.
    expect(results.map((r) => r.infoHash)).toEqual([HASH_B, HASH_A]);
    expect(results.map((r) => r.source)).toEqual(["rutor-movies", "rutor-movies"]);
    expect(askedUrls()).toEqual(
      MOVIE_ORDER.map((cat) => `https://rutor.info/search/0/${cat}/100/2/flimberwump/`),
    );
  });

  it("asks the first host for each TV category and tags its rows rutor-tv", async () => {
    serve(() => okPage(page([ROW_FOUR_CELL, ROW_FIVE_CELL])));
    const results = await rutorTv.search("flimberwump");
    expect(results.map((r) => r.infoHash)).toEqual([HASH_B, HASH_A]);
    expect(results.map((r) => r.source)).toEqual(["rutor-tv", "rutor-tv"]);
    expect(askedUrls()).toEqual(
      TV_ORDER.map((cat) => `https://rutor.info/search/0/${cat}/100/2/flimberwump/`),
    );
  });

  it("browses each mapped category for an empty query", async () => {
    serve(() => okPage(page([])));
    expect(await rutorMovies.search("")).toEqual([]);
    expect(await rutorTv.search("")).toEqual([]);
    expect(askedUrls()).toEqual([
      ...MOVIE_ORDER.map((cat) => `https://rutor.info/browse/0/${cat}/0/0`),
      ...TV_ORDER.map((cat) => `https://rutor.info/browse/0/${cat}/0/0`),
    ]);
  });

  it("moves on to the mirror when the first host does not answer", async () => {
    serve(
      () => new TypeError("fetch failed"),
      (cat) => okPage(page(cat === 4 ? [ROW_CYRILLIC] : [])),
    );
    const results = await rutorTv.search("flimberwump");
    expect(results.map((r) => r.source)).toEqual(["rutor-tv"]);
    expect(askedUrls().some((url) => hostOf(url) === "rutor.is")).toBe(true);
    expect(askedUrls().every((url) => TV_ORDER.includes(Number(new URL(url).pathname.split("/")[3])))).toBe(true);
  });

  it("moves on to the mirror when a host answers with a status that is not ok", async () => {
    serve(
      () => failed(404),
      (cat) => okPage(page(cat === 4 ? [ROW_CYRILLIC] : [])),
    );
    expect(await rutorTv.search("flimberwump")).toHaveLength(1);
    expect(askedUrls().some((url) => hostOf(url) === "rutor.is")).toBe(true);
  });

  // A mirror can answer 200 with something that is not the forum at all (an
  // error document), which must read as a source that is down, not as a
  // search with no matches.
  it("moves on to the mirror when the page has no results table", async () => {
    serve(
      () => okPage("<br /><b>Fatal error</b>: Uncaught TypeError"),
      (cat) => okPage(page(cat === 4 ? [ROW_CYRILLIC] : [])),
    );
    expect(await rutorTv.search("flimberwump")).toHaveLength(1);
    expect(askedUrls().some((url) => hostOf(url) === "rutor.is")).toBe(true);
  });

  it("moves on to the mirror when the results table has rows but none can be read", async () => {
    serve(
      () => okPage(page([ROW_NO_MAGNET, ROW_BAD_MAGNET])),
      (cat) => okPage(page(cat === 4 ? [ROW_CYRILLIC] : [])),
    );
    expect(await rutorTv.search("flimberwump")).toHaveLength(1);
    expect(askedUrls().some((url) => hostOf(url) === "rutor.is")).toBe(true);
  });

  it("reports the last host's status when no host answers", async () => {
    serve(
      () => failed(403),
      () => failed(404),
    );
    await expect(rutorMovies.search("flimberwump")).rejects.toThrow("RuTor returned 404");
  });

  it("passes the last host's retry failure through when no host answers", async () => {
    const first = new HttpError(
      503,
      "Request to https://rutor.info/search/0/1/100/2/flimberwump/ failed after 1 retries (HTTP 503)",
    );
    const second = new HttpError(
      503,
      "Request to https://rutor.is/search/0/1/100/2/flimberwump/ failed after 1 retries (HTTP 503)",
    );
    serve(
      () => first,
      () => second,
    );
    await expect(rutorMovies.search("flimberwump")).rejects.toBe(second);
  });

  it("says so when no host answers with a results page", async () => {
    serve(() => okPage("<html><title>maintenance</title></html>"));
    await expect(rutorMovies.search("flimberwump")).rejects.toThrow("did not answer with a results page");
    expect(mockFetch).toHaveBeenCalledTimes(MOVIE_ORDER.length * 2);
  });

  it("says so when no host answers with a usable row", async () => {
    serve(() => okPage(page([ROW_NO_MAGNET])));
    await expect(rutorMovies.search("flimberwump")).rejects.toThrow("no usable rows");
  });

  it("reads a search with no matches as an empty list", async () => {
    serve(() => okPage(page([])));
    expect(await rutorMovies.search("zzqqxxwwv")).toEqual([]);
    expect(askedUrls()).toEqual(
      MOVIE_ORDER.map((cat) => `https://rutor.info/search/0/${cat}/100/2/zzqqxxwwv/`),
    );
  });

  it("passes the caller's cancel through without trying the mirror", async () => {
    const ctrl = new AbortController();
    serve(() => {
      ctrl.abort();
      return new Error("aborted");
    });
    await expect(rutorMovies.search("flimberwump", { signal: ctrl.signal })).rejects.toThrow("aborted");
    expect(askedUrls().every((url) => hostOf(url) === "rutor.info")).toBe(true);
  });
});
