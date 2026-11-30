import type { SourceId } from "../sources/types";
import { selectTheme } from "./themes";
export { ANSI_THEME_ENV, THEME_ENV, THEME_IDS, themeIdFromEnv } from "./themes";
export type { ThemeId } from "./themes";

const selected = selectTheme();

export const COLOR = {
  accent: selected.overrides.color?.accent ?? "#a78bfa",
  text: selected.overrides.color?.text ?? "#e9e4f5",
  alt: selected.overrides.color?.alt ?? "#b9a7e6",
  good: selected.overrides.color?.good ?? "#86d6a2",
  warn: selected.overrides.color?.warn ?? "#f0c560",
  bad: selected.overrides.color?.bad ?? "#ee7d92",
  bright: selected.overrides.color?.bright ?? "#d8b4fe",
} as const;

export const ICON = {
  done: "✓",
  error: "✗",
  pending: "·",
  pointer: "❯",
  dot: "·",
  warn: "⚠",
  bar: "▌",
  down: "↓",
  up: "↑",
  peer: "•",
  pause: "⏸",
} as const;

export const RULE = selected.overrides.rule ?? "#6b6577";

export const GUTTER = 2;

export const SOURCE_STYLE: Record<SourceId, { tag: string; color: string }> = {
  fitgirl: { tag: "FG", color: COLOR.accent },
  yts: { tag: "YTS", color: COLOR.good },
  eztv: { tag: "EZTV", color: COLOR.warn },
  nyaa: { tag: "NYAA", color: COLOR.bright },
  subsplease: { tag: "SUB", color: COLOR.alt },
  "tpb-movies": { tag: "TPB", color: selected.overrides.sourceCyan ?? "#5fd0c5" },
  "tpb-tv": { tag: "TPB", color: selected.overrides.sourceCyan ?? "#5fd0c5" },
  bittorrented: { tag: "BT", color: selected.overrides.sourceBlue ?? "#7db8f0" },
};

// Tolerant lookup: a source id may be absent (a pasted magnet / bare infohash) or
// no longer exist (a removed source persisted in old history/seeds). Fall back to a
// neutral tag rather than indexing SOURCE_STYLE and crashing on `undefined`.
export function sourceStyle(id?: SourceId): { tag: string; color: string } {
  const s = id ? (SOURCE_STYLE as Record<string, { tag: string; color: string }>)[id] : undefined;
  return s ?? { tag: "•", color: COLOR.alt };
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function lerpHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = rgb(a);
  const [br, bg, bb] = rgb(b);
  const c = (x: number, y: number) =>
    Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, "0");
  return `#${c(ar, br)}${c(ag, bg)}${c(ab, bb)}`;
}

export const ACCENT_RAMP: readonly [string, string] = [COLOR.accent, COLOR.bright];
export const PAUSED = selected.overrides.paused ?? "#7c7785";
export const CARD_BORDER = selected.overrides.square
  ? RULE
  : lerpHex(COLOR.accent, RULE, 0.55);

export const THEME = {
  id: selected.id,
  ansi: selected.id === "ansi",
  borderStyle: selected.overrides.square ? "single" : "round",
  topCorners: selected.overrides.square ? (["┌", "┐"] as const) : (["╭", "╮"] as const),
  gradient: !selected.overrides.logoStops,
  logoBase: selected.overrides.logoBase,
  logoShade: selected.overrides.logoShade,
  logoStops: selected.overrides.logoStops,
  sprout: selected.overrides.sprout,
} as const;
