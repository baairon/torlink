import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, saveConfig } from "./config";
import { configFile } from "./paths";
import { applyIndexers, parseIndexers } from "./indexers";
import { getSource, setCustomSources, SOURCES, sourcesByGroup } from "../sources/registry";
import { sourceStyle } from "../ui/theme";
import { setBindAddress, uninstallBindShim, unroutableAddress } from "../util/bind";

const URL_OK = "https://feeds.example/search?q={query}&key=s3cret";

async function writeConfig(value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(configFile), { recursive: true });
  await fs.writeFile(configFile, typeof value === "string" ? value : JSON.stringify(value), "utf8");
}

afterEach(async () => {
  setCustomSources([]);
  await fs.rm(configFile, { force: true });
  await fs.rm(`${configFile}.invalid`, { force: true });
});

describe("parseIndexers", () => {
  it("reads nothing from a config with no indexers", () => {
    expect(parseIndexers(undefined)).toEqual({ sources: [], problems: [] });
  });

  it("turns an entry into a source under its own id, label and tabs", () => {
    const { sources, problems } = parseIndexers([
      { name: "My Index", url: URL_OK, categories: ["movies", "TV", "movies"] },
    ]);
    expect(problems).toEqual([]);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      id: "custom:my-index",
      label: "My Index",
      groups: ["Movies", "TV"],
      homepage: "https://feeds.example",
      reportsHealth: false,
    });
  });

  it("leaves a source with no categories under All only", () => {
    const { sources } = parseIndexers([{ name: "mine", url: URL_OK }]);
    expect(sources[0]!.groups).toBeUndefined();
  });

  it("skips what it cannot use and says why, without quoting the url", () => {
    const { sources, problems } = parseIndexers([
      { name: "ok", url: URL_OK },
      { name: "ok", url: URL_OK },
      { name: "plain", url: "https://feeds.example/latest.xml?key=s3cret" },
      { name: "ftp", url: "ftp://feeds.example/{query}?key=s3cret" },
      { name: "typo", url: URL_OK, categories: ["music"] },
      { url: URL_OK },
      "nonsense",
    ]);
    expect(sources.map((s) => s.id)).toEqual(["custom:ok"]);
    expect(problems).toEqual([
      'indexer "ok" skipped: its name is already used above',
      'indexer "plain" skipped: its url has no {query}',
      'indexer "ftp" skipped: it needs a "url" starting with http:// or https://',
      'indexer "typo" skipped: unknown category "music" (games, movies, tv, anime)',
      'indexer #6 skipped: it needs a "name" with a letter or digit in it',
      'indexer #7 skipped: it needs a "name" with a letter or digit in it',
    ]);
    expect(problems.join(" ")).not.toContain("s3cret");
  });

  it("keeps an indexer on this machine reachable while torlink is bound to an interface", async () => {
    const feed = `<rss><channel><item><title>Local</title><link>magnet:?xt=urn:btih:${"a".repeat(40)}</link></item></channel></rss>`;
    const hosts: (string | undefined)[] = [];
    const server = http.createServer((req, res) => {
      hosts.push(req.headers.host);
      res.end(feed);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const { sources } = parseIndexers([
        { name: "local", url: `http://localhost:${port}/api?q={query}` },
      ]);
      // An address this host does not have: every bound connection fails.
      setBindAddress(unroutableAddress());
      const results = await sources[0]!.search("x");
      expect(results.map((r) => r.name)).toEqual(["Local"]);
      expect(hosts).toEqual([`127.0.0.1:${port}`]);
    } finally {
      uninstallBindShim();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("refuses an indexers value that is not a list", () => {
    expect(parseIndexers({ name: "mine" }).problems).toEqual(['"indexers" must be a list']);
  });
});

describe("applyIndexers", () => {
  it("adds config.json's indexers after the built-in sources", async () => {
    const builtIn = SOURCES.length;
    await writeConfig({ indexers: [{ name: "mine", url: URL_OK, categories: ["games"] }] });

    expect(await applyIndexers()).toEqual([]);
    expect(SOURCES).toHaveLength(builtIn + 1);
    expect(getSource("custom:mine").label).toBe("mine");
    const games = sourcesByGroup().find((g) => g.group === "Games")!.sources;
    expect(games.map((s) => s.id)).toEqual(["fitgirl", "custom:mine"]);
  });

  it("changes nothing when there is no config file", async () => {
    const builtIn = SOURCES.length;
    expect(await applyIndexers()).toEqual([]);
    expect(SOURCES).toHaveLength(builtIn);
  });

  it("reports a config file that is not JSON", async () => {
    await writeConfig('{ "indexers": [ }');
    expect(await applyIndexers()).toEqual([
      "the file is not valid JSON, so nothing in it was read",
    ]);
  });
});

describe("loadConfig", () => {
  it("reads square corners, however the word is cased or spaced", async () => {
    for (const written of ["square", "Square", " SQUARE "]) {
      await writeConfig({ corners: written });
      expect((await loadConfig()).corners).toBe("square");
    }
  });

  it("keeps the round corners for anything else", async () => {
    expect((await loadConfig()).corners).toBeUndefined();
    for (const written of ["round", "squared", "", 1, true, null, ["square"]]) {
      await writeConfig({ corners: written });
      expect((await loadConfig()).corners).toBeUndefined();
    }
  });
});

describe("saveConfig", () => {
  it("keeps the hand-written corners when the app saves its own settings", async () => {
    await writeConfig({ downloadDir: "/old", trackers: [], corners: "square" });

    const config = await loadConfig();
    await saveConfig({ ...config, downloadDir: "/new" });

    expect(JSON.parse(await fs.readFile(configFile, "utf8"))).toEqual({
      downloadDir: "/new",
      trackers: [],
      corners: "square",
    });
  });

  it("keeps the hand-written indexers when the app saves its own settings", async () => {
    const indexers = [{ name: "mine", url: URL_OK, categories: ["anime"] }];
    await writeConfig({ downloadDir: "/old", trackers: [], indexers });

    const config = await loadConfig();
    await saveConfig({ ...config, downloadDir: "/new", trackers: ["udp://t.example:1/announce"] });

    expect(JSON.parse(await fs.readFile(configFile, "utf8"))).toEqual({
      downloadDir: "/new",
      trackers: ["udp://t.example:1/announce"],
      indexers,
    });
    await expect(fs.access(`${configFile}.invalid`)).rejects.toThrow();
  });

  it("sets aside a config file that does not parse before replacing it", async () => {
    const typed = `{ "indexers": [ { "name": "mine", "url": "${URL_OK}" }, ] }`;
    await writeConfig(typed);

    await saveConfig({ downloadDir: "/new", trackers: [] });

    expect(await fs.readFile(`${configFile}.invalid`, "utf8")).toBe(typed);
    expect(JSON.parse(await fs.readFile(configFile, "utf8"))).toEqual({
      downloadDir: "/new",
      trackers: [],
    });
  });
});

describe("sourceStyle", () => {
  it("tags an indexer the user added with its own name, cut to the column", () => {
    expect(sourceStyle("custom:my-index").tag).toBe("MYIN");
    expect(sourceStyle("custom:x").tag).toBe("X");
  });

  it("keeps the neutral tag for an id it has never heard of", () => {
    expect(sourceStyle("gone").tag).toBe("•");
    expect(sourceStyle(undefined).tag).toBe("•");
  });
});

describe("parseIndexers and a login in the url", () => {
  it("skips the indexer and says why, instead of an indexer that never answers", () => {
    const { sources, problems } = parseIndexers([
      { name: "auth", url: "https://user:hunter2@host.example/api?q={query}" },
    ]);
    expect(sources).toEqual([]);
    expect(problems).toEqual([
      'indexer "auth" skipped: its url carries a login (user:pass@), which torlink does not send',
    ]);
  });
});

describe("a config file saved with a byte order mark", () => {
  // What an editor or a Windows shell puts in front of the file: nothing an
  // editor shows, and JSON.parse refuses it.
  const written = { downloadDir: "/mine", corners: "square", indexers: [{ name: "mine", url: URL_OK }] };
  const saves: [string, Buffer][] = [
    ["UTF-8", Buffer.from(`\uFEFF${JSON.stringify(written)}`, "utf8")],
    ["UTF-16", Buffer.from(`\uFEFF${JSON.stringify(written)}`, "utf16le")],
  ];

  it.each(saves)("is read as the %s it is, and kept when settings are saved", async (_name, bytes) => {
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await fs.writeFile(configFile, bytes);

    expect(await applyIndexers()).toEqual([]);
    expect(getSource("custom:mine").label).toBe("mine");
    const config = await loadConfig();
    expect(config).toMatchObject({ downloadDir: "/mine", corners: "square" });

    await saveConfig({ ...config, downloadDir: "/new" });
    expect(JSON.parse(await fs.readFile(configFile, "utf8"))).toMatchObject({
      downloadDir: "/new",
      indexers: written.indexers,
    });
    await expect(fs.stat(`${configFile}.invalid`)).rejects.toThrow();
  });
});
