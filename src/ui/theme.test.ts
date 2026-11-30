import { describe, expect, it } from "vitest";
import {
  ACCENT_RAMP,
  CARD_BORDER,
  COLOR,
  PAUSED,
  RULE,
  SOURCE_STYLE,
  THEME,
} from "./theme";
import {
  ANSI_THEME_ENV,
  THEME_ENV,
  THEME_IDS,
  selectTheme,
  themeIdFromEnv,
} from "./themes";

const ANSI_NAMES = new Set([
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "blackBright",
  "redBright",
  "greenBright",
  "yellowBright",
  "blueBright",
  "magentaBright",
  "cyanBright",
  "whiteBright",
]);

describe("terminal ANSI theme", () => {
  it("keeps every existing default colour and rounded edge unchanged", () => {
    expect({
      ...THEME,
      color: COLOR,
      rule: RULE,
      paused: PAUSED,
      cardBorder: CARD_BORDER,
      accentRamp: ACCENT_RAMP,
    }).toMatchObject({
      id: "default",
      ansi: false,
      color: {
        accent: "#a78bfa",
        text: "#e9e4f5",
        alt: "#b9a7e6",
        good: "#86d6a2",
        warn: "#f0c560",
        bad: "#ee7d92",
        bright: "#d8b4fe",
      },
      rule: "#6b6577",
      paused: "#7c7785",
      cardBorder: "#8676b2",
      accentRamp: ["#a78bfa", "#d8b4fe"],
      borderStyle: "round",
      topCorners: ["╭", "╮"],
      gradient: true,
      logoStops: undefined,
      sprout: undefined,
    });
    expect(SOURCE_STYLE).toEqual({
      fitgirl: { tag: "FG", color: "#a78bfa" },
      yts: { tag: "YTS", color: "#86d6a2" },
      eztv: { tag: "EZTV", color: "#f0c560" },
      nyaa: { tag: "NYAA", color: "#d8b4fe" },
      subsplease: { tag: "SUB", color: "#b9a7e6" },
      "tpb-movies": { tag: "TPB", color: "#5fd0c5" },
      "tpb-tv": { tag: "TPB", color: "#5fd0c5" },
      bittorrented: { tag: "BT", color: "#7db8f0" },
    });
  });

  it("uses only terminal-controlled ANSI colours when opted in", () => {
    const { id, overrides } = selectTheme({ [ANSI_THEME_ENV]: "1" });
    const colors = [
      ...Object.values(overrides.color ?? {}),
      overrides.rule,
      overrides.paused,
      ...(overrides.logoStops ?? []),
      overrides.sprout,
      overrides.sourceCyan,
      overrides.sourceBlue,
    ].filter((color): color is string => typeof color === "string");

    expect(id).toBe("ansi");
    expect(overrides.square).toBe(true);
    expect(colors.every((color) => ANSI_NAMES.has(color))).toBe(true);
    expect(colors.some((color) => color.startsWith("#"))).toBe(false);
  });

  it("selects every named theme and falls back softly on an unknown name", () => {
    for (const id of THEME_IDS) {
      expect(themeIdFromEnv({ [THEME_ENV]: id })).toBe(id);
      expect(selectTheme({ [THEME_ENV]: id }).id).toBe(id);
    }
    expect(themeIdFromEnv({ [THEME_ENV]: "unknown" })).toBe("default");
    expect(themeIdFromEnv({ [THEME_ENV]: " OCEAN " })).toBe("ocean");
  });

  it("lets the named selector override the legacy ANSI switch", () => {
    expect(
      themeIdFromEnv({ [THEME_ENV]: "forest", [ANSI_THEME_ENV]: "1" }),
    ).toBe("forest");
    expect(
      themeIdFromEnv({ [THEME_ENV]: "default", [ANSI_THEME_ENV]: "1" }),
    ).toBe("default");
  });

  it("keeps the legacy ANSI switch presence-based", () => {
    expect(themeIdFromEnv({ [ANSI_THEME_ENV]: "" })).toBe("default");
    expect(themeIdFromEnv({ [ANSI_THEME_ENV]: "1" })).toBe("ansi");
    expect(themeIdFromEnv({ [ANSI_THEME_ENV]: "yes" })).toBe("ansi");
    expect(themeIdFromEnv({ [ANSI_THEME_ENV]: "ocean" })).toBe("ocean");
    expect(themeIdFromEnv({ [ANSI_THEME_ENV]: "forest" })).toBe("forest");
    expect(themeIdFromEnv({ [ANSI_THEME_ENV]: "sunset" })).toBe("sunset");
  });
});
