import { describe, expect, it } from "vitest";
import { parseTrackers } from "../config/trackers";
import { buildMagnet } from "./magnet";
import { DEFAULT_TRACKERS } from "./public-trackers";

describe("DEFAULT_TRACKERS", () => {
  it("contains all 94 trackers_all entries plus the three previous defaults", () => {
    expect(DEFAULT_TRACKERS).toHaveLength(97);
    expect(new Set(DEFAULT_TRACKERS).size).toBe(DEFAULT_TRACKERS.length);
    expect(DEFAULT_TRACKERS.filter((tracker) => tracker.startsWith("udp://"))).toHaveLength(61);
    expect(DEFAULT_TRACKERS.filter((tracker) => tracker.startsWith("http://"))).toHaveLength(20);
    expect(DEFAULT_TRACKERS.filter((tracker) => tracker.startsWith("https://"))).toHaveLength(16);
  });

  it("contains only unique trackers with schemes torlink accepts", () => {
    expect(parseTrackers(DEFAULT_TRACKERS.join("\n"))).toEqual([...DEFAULT_TRACKERS]);
  });

  it("is announced in full by a generated magnet", () => {
    const magnet = buildMagnet("abcdef0123456789abcdef0123456789abcdef01", "Thing");
    expect(new URL(magnet).searchParams.getAll("tr")).toEqual([...DEFAULT_TRACKERS]);
  });
});
