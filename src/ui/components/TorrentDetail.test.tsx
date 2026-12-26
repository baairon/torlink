import { useState } from "react";
import { useInput } from "ink";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCustomSources } from "../../sources/registry";
import type { Source, TorrentResult } from "../../sources/types";
import { renderUI, type RenderedUI } from "../testHarness";
import { TorrentDetail } from "./TorrentDetail";

const row: TorrentResult = {
  infoHash: "a".repeat(40), name: "Example release", source: "custom:description",
  seeders: 1, leechers: 0, sizeBytes: 1, magnet: "magnet:?xt=urn:btih:example",
};
let ui: RenderedUI | undefined;
afterEach(() => {
  ui?.unmount();
  ui = undefined;
  setCustomSources([]);
});
function source(getDescription: Source["getDescription"]): void {
  setCustomSources([{
    id: row.source, label: "Example", homepage: "https://example.invalid", reportsHealth: true,
    search: async () => [], getDescription,
  }]);
}
function mount(result = row, height = 20, width = 72): RenderedUI {
  ui = renderUI(<TorrentDetail r={result} height={height} width={width} />);
  return ui;
}

describe("torrent description UI", () => {
  it("shows source prose and keeps existing actions", async () => {
    const get = vi.fn();
    source(get);
    const u = mount({ ...row, description: "<p>Uploader release notes.</p>" });
    await vi.waitFor(() => expect(u.frame()).toContain("DESCRIPTION"));
    expect(u.frame()).toContain("Uploader release notes.");
    expect(u.frame()).toContain("Download");
    expect(u.frame()).toContain("Copy");
    expect(u.frame()).toContain("Export");
    expect(get).not.toHaveBeenCalled();
  });
  it("shows an honest fallback for a source without a description", async () => {
    const u = mount({ ...row, source: "eztv" });
    await vi.waitFor(() => expect(u.frame()).toContain("No description available from this source."));
  });
  it("loads lazily and reports provider failures without hiding actions", async () => {
    let reject!: (e: Error) => void;
    source(() => new Promise((_, fail) => { reject = fail; }));
    const u = mount({ ...row, descriptionId: "1" });
    await vi.waitFor(() => expect(u.frame()).toContain("Loading description"));
    reject(new Error("offline"));
    await vi.waitFor(() => expect(u.frame()).toContain("Could not load description."));
    expect(u.frame()).toContain("Download");
  });
  it("uses the fetched description and updates its scroll range", async () => {
    let resolve!: (s: string) => void;
    source(() => new Promise((done) => { resolve = done; }));
    const u = mount({ ...row, descriptionId: "1" }, 15);
    await vi.waitFor(() => expect(u.frame()).toContain("Loading description"));
    resolve(Array.from({ length: 30 }, (_, i) => `Fetched line ${i + 1}`).join("\n"));
    await vi.waitFor(() => expect(u.frame()).toContain("Fetched line 1"));
    for (let i = 0; i < 4; i++) { u.press("\u001b[6~"); await new Promise((r) => setTimeout(r, 30)); }
    await vi.waitFor(() => expect(u.frame()).toContain("Fetched line 30"));
    expect(u.frame()).toContain("Download");
    expect(u.frame().split("\n").length).toBeLessThanOrEqual(16);
  });
  it("scrolls wrapped Unicode prose in a short pane with arrows and page keys", async () => {
    const text = Array.from({ length: 25 }, (_, i) => `Line ${i + 1}: 日本語 😀 release notes that wrap onto another row.`).join("\n");
    const u = mount({ ...row, description: text }, 12, 48);
    await vi.waitFor(() => expect(u.frame()).toContain("Example release"));
    u.press("\u001b[B");
    await vi.waitFor(() => expect(u.frame()).not.toContain("Example release"));
    for (let i = 0; i < 10; i++) { u.press("\u001b[6~"); await new Promise((r) => setTimeout(r, 30)); }
    await vi.waitFor(() => expect(u.frame()).toContain("Line 25:"));
    expect(u.frame()).not.toContain("Line 1:");
    expect(u.frame()).toContain("Export");
    expect(u.frame().split("\n").length).toBeLessThanOrEqual(13);
    for (let i = 0; i < 10; i++) { u.press("\u001b[5~"); await new Promise((r) => setTimeout(r, 30)); }
    await vi.waitFor(() => expect(u.frame()).toContain("Example release"));
  });
  it("aborts a replaced request and ignores its late answer", async () => {
    let finish!: (s: string) => void;
    let signal: AbortSignal | undefined;
    source((_r, opts) => {
      signal = opts?.signal;
      return new Promise((resolve) => { finish = resolve; });
    });
    function Switcher() {
      const [r, setRow] = useState({ ...row, descriptionId: "1" });
      useInput((input) => { if (input === "x") setRow({ ...row, descriptionId: "2", description: "Second result prose" }); });
      return <TorrentDetail r={r} height={20} width={72} />;
    }
    ui = renderUI(<Switcher />);
    const u = ui;
    await vi.waitFor(() => expect(u.frame()).toContain("Loading description"));
    u.press("x");
    await vi.waitFor(() => expect(u.frame()).toContain("Second result prose"));
    expect(signal?.aborted).toBe(true);
    finish("Stale first result prose");
    await new Promise((r) => setTimeout(r, 50));
    expect(u.frame()).not.toContain("Stale first result prose");
    expect(u.frame()).toContain("Second result prose");
  });
});
