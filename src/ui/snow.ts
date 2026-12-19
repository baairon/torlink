// Winter snow for the splash. Most flakes are single braille dots, eight
// places to a cell, so they fall a quarter row at a time; the nearest few are
// whole glyphs. What lands builds a bank on the last row that melts off.

export const SNOW_TICK_MS = 50;
const DENSITY = 1 / 45; // flakes per cell
const NEAR = "*+×"; // one flake in five is one of these
const MELT = 0.008; // chance per tick a bank cell loses a level
const BANK = " ▁▂▃"; // settled snow, by depth
// A braille cell's dots, by quarter row, then half column.
const DOT = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];

interface Flake {
  x: number;
  y: number;
  fall: number; // rows per tick
  sway: number; // where it is in its swing
  glyph: string; // empty on a dot
}

export interface SnowField {
  w: number;
  h: number;
  tick: number;
  flakes: Flake[];
  bank: Uint8Array;
}

// Five weeks: December 7 through January 10.
export function isSnowSeason(now = new Date()): boolean {
  const day = now.getDate();
  return now.getMonth() === 11 ? day >= 7 : now.getMonth() === 0 && day <= 10;
}

export function newSnow(w: number, h: number, rand = Math.random): SnowField {
  const flakes = Array.from({ length: Math.floor(w * h * DENSITY) }, (_, i) => {
    const glyph = i % 5 ? "" : NEAR[i % NEAR.length]!;
    return {
      x: rand() * w,
      y: rand() * Math.max(1, h - 1),
      fall: glyph ? 0.11 + rand() * 0.05 : 0.04 + rand() * 0.05,
      sway: rand() * 2 * Math.PI,
      glyph,
    };
  });
  return { w, h, tick: 0, flakes, bank: new Uint8Array(w) };
}

export function stepSnow(s: SnowField, rand = Math.random): void {
  s.tick++;
  for (const f of s.flakes) {
    f.y += f.fall;
    // A slow swing, wider the nearer the flake.
    f.x = (f.x + Math.sin(s.tick * 0.04 + f.sway) * f.fall * 0.8 + s.w) % s.w;
    if (f.y < s.h - 1) continue;
    const x = Math.floor(f.x);
    s.bank[x] = Math.min(BANK.length - 1, (s.bank[x] ?? 0) + 1);
    f.x = rand() * s.w;
    f.y = 0;
  }
  for (let x = 0; x < s.w; x++) if (s.bank[x] && rand() < MELT) s.bank[x]!--;
}

// The text of every cell that holds something, keyed y * w + x. Dots that
// share a cell share its glyph, and are dimmed behind the near flakes.
export function drawSnow(s: SnowField): Map<number, string> {
  const dots = new Map<number, number>();
  const cells = new Map<number, string>();
  for (const f of s.flakes) {
    const at = Math.floor(f.y) * s.w + Math.floor(f.x);
    if (f.glyph) cells.set(at, f.glyph);
    else dots.set(at, (dots.get(at) ?? 0) | DOT[Math.floor((f.y % 1) * 4) * 2 + Math.floor((f.x % 1) * 2)]!);
  }
  for (const [at, bits] of dots) {
    if (!cells.has(at)) cells.set(at, `\x1b[2m${String.fromCharCode(0x2800 | bits)}\x1b[22m`);
  }
  s.bank.forEach((depth, x) => depth && cells.set((s.h - 1) * s.w + x, BANK[depth]!));
  return cells;
}
