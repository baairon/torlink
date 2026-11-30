export const THEME_ENV = "TORLINK_THEME";
export const ANSI_THEME_ENV = "TORLINK_ANSI_COLORS";
export const THEME_IDS = ["default", "ansi", "ocean", "forest", "sunset"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

type ColorRoles = {
  accent: string;
  text: string;
  alt: string;
  good: string;
  warn: string;
  bad: string;
  bright: string;
};

export interface ThemeOverrides {
  color?: ColorRoles;
  rule?: string;
  paused?: string;
  logoBase?: string;
  logoShade?: string;
  logoStops?: readonly [string, string, string, string, string];
  sprout?: string;
  sourceCyan?: string;
  sourceBlue?: string;
  square?: boolean;
}

const THEMES: Record<Exclude<ThemeId, "default">, ThemeOverrides> = {
  ansi: {
    color: {
      accent: "magenta", text: "white", alt: "blueBright", good: "green",
      warn: "yellow", bad: "red", bright: "magentaBright",
    },
    rule: "blackBright",
    paused: "blackBright",
    logoStops: ["whiteBright", "magentaBright", "magenta", "blue", "blackBright"],
    sprout: "green",
    sourceCyan: "cyan",
    sourceBlue: "blue",
    square: true,
  },
  ocean: {
    color: {
      accent: "#67c6e3", text: "#e6f4f8", alt: "#9ac4d0", good: "#7bdba3",
      warn: "#edc76d", bad: "#ef8291", bright: "#b8e8f2",
    },
    rule: "#526b75", paused: "#70838a", logoBase: "#2f7f99", logoShade: "#28505f",
    sprout: "#62dd8b", sourceCyan: "#66d9d1", sourceBlue: "#78aee8",
  },
  forest: {
    color: {
      accent: "#8fcf8b", text: "#edf5e9", alt: "#b4cfae", good: "#76d69a",
      warn: "#e3c66f", bad: "#e58484", bright: "#c0e6ad",
    },
    rule: "#586957", paused: "#758073", logoBase: "#4f8e54", logoShade: "#36563b",
    sprout: "#74e394", sourceCyan: "#72cbb5", sourceBlue: "#83aeda",
  },
  sunset: {
    color: {
      accent: "#ee9a78", text: "#f7ece7", alt: "#dfb6a7", good: "#8bd3a7",
      warn: "#f0c560", bad: "#ef7d88", bright: "#f5c2a8",
    },
    rule: "#735f5a", paused: "#887773", logoBase: "#b65f55", logoShade: "#713e42",
    sprout: "#79d992", sourceCyan: "#70c9c0", sourceBlue: "#83aee2",
  },
};

export function themeIdFromEnv(env: NodeJS.ProcessEnv = process.env): ThemeId {
  const requested = env[THEME_ENV]?.trim().toLowerCase();
  if (requested) {
    return (THEME_IDS as readonly string[]).includes(requested)
      ? (requested as ThemeId)
      : "default";
  }
  const legacy = env[ANSI_THEME_ENV]?.trim().toLowerCase();
  if (!legacy) return "default";
  return (THEME_IDS as readonly string[]).includes(legacy)
    ? (legacy as ThemeId)
    : "ansi";
}

export function selectTheme(env: NodeJS.ProcessEnv = process.env): {
  id: ThemeId;
  overrides: ThemeOverrides;
} {
  const id = themeIdFromEnv(env);
  return { id, overrides: id === "default" ? {} : THEMES[id] };
}
