import { describe, expect, it } from "vitest";
import { drawSnow, isSnowSeason, newSnow, stepSnow } from "./snow";

// Deterministic stand-in for Math.random.
function seeded(seed = 1): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe("snow", () => {
  it("falls for five weeks, from December 7 through January 10", () => {
    const days = (from: Date, to: Date): number => Math.round((to.getTime() - from.getTime()) / 86_400_000);
    expect(days(new Date(2026, 11, 7), new Date(2027, 0, 11))).toBe(35);
    expect(isSnowSeason(new Date(2026, 11, 6))).toBe(false);
    expect(isSnowSeason(new Date(2026, 11, 7))).toBe(true);
    expect(isSnowSeason(new Date(2026, 11, 31))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 10))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 11))).toBe(false);
    expect(isSnowSeason(new Date(2027, 6, 7))).toBe(false);
  });

  it("keeps every frame inside the field", () => {
    const rand = seeded();
    const snow = newSnow(40, 12, rand);
    for (let i = 0; i < 2000; i++) {
      stepSnow(snow, rand);
      for (const at of drawSnow(snow).keys()) {
        expect(at).toBeGreaterThanOrEqual(0);
        expect(at).toBeLessThan(40 * 12);
      }
    }
  });

  it("moves a dot a quarter row at a time", () => {
    const snow = newSnow(40, 12, seeded());
    snow.flakes = [{ x: 5.2, y: 2, fall: 0.05, sway: 0, glyph: "" }];
    const seen = new Set<string>();
    for (let i = 0; i < 19; i++) {
      stepSnow(snow);
      const [[at, text] = [-1, ""]] = [...drawSnow(snow)];
      expect(Math.floor(at / 40)).toBe(2);
      seen.add(text);
    }
    expect(seen.size).toBeGreaterThanOrEqual(4);
    expect([...seen].join("")).toMatch(/^(\x1b\[2m[\u2801-\u28ff]\x1b\[22m)+$/);
  });

  it("banks what lands on the last row, then melts it", () => {
    const rand = seeded();
    const snow = newSnow(40, 12, rand);
    const bank = (): string[] => [...drawSnow(snow)].filter(([at]) => at >= 40 * 11).map(([, text]) => text);
    for (let i = 0; i < 1000; i++) stepSnow(snow, rand);
    expect(bank().join("")).toMatch(/^[▁▂▃]+$/);

    snow.flakes.length = 0;
    for (let i = 0; i < 10000; i++) stepSnow(snow, rand);
    expect(drawSnow(snow).size).toBe(0);
  });

  it("survives a field too small to hold a flake", () => {
    for (const [w, h] of [[0, 0], [1, 1], [80, 1]] as const) {
      const snow = newSnow(w, h);
      stepSnow(snow);
      expect(() => drawSnow(snow)).not.toThrow();
    }
  });
});
