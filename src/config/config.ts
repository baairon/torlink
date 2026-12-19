import { promises as fs } from "node:fs";
import { configFile, defaultDownloadDir } from "./paths";
import { OWNER_ONLY, serializeWrites, writeJsonAtomic } from "../util/atomic";
import { decodeText } from "../util/decode";

export interface Config {
  downloadDir: string;
  trackers: string[];
  // Written by hand: "square" draws every box with square corners, for anyone
  // whose other terminal apps do. Left out, the corners stay round.
  corners?: "square";
  // Written by hand: false keeps the splash plain all year. Left out, it
  // follows the season (snow from December 7 through January 10).
  seasonal?: false;
}

export const defaultConfig: Config = {
  downloadDir: defaultDownloadDir,
  trackers: [],
};

export async function loadConfig(): Promise<Config> {
  let raw: string;
  try {
    // Written by hand, so in whatever its editor saved it as (decodeText).
    raw = decodeText(await fs.readFile(configFile));
  } catch {
    return { ...defaultConfig, trackers: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<Config>;
    const cfg: Config = {
      downloadDir:
        typeof parsed.downloadDir === "string" && parsed.downloadDir
          ? parsed.downloadDir
          : defaultDownloadDir,
      trackers: Array.isArray(parsed.trackers)
        ? parsed.trackers.filter((t): t is string => typeof t === "string" && t.length > 0)
        : [],
    };
    const corners: unknown = parsed.corners;
    if (typeof corners === "string" && corners.trim().toLowerCase() === "square") {
      cfg.corners = "square";
    }
    if (parsed.seasonal === false) cfg.seasonal = false;
    return cfg;
  } catch {
    return { ...defaultConfig, trackers: [] };
  }
}

const write = serializeWrites();

// config.json also holds what the user wrote by hand (their own indexers, see
// indexers.ts), under keys nothing here knows. The known fields are laid over
// whatever the file already has instead of replacing it. A file that does not
// parse is about to be replaced whole, so what was typed into it is set aside
// beside it first.
export function saveConfig(config: Config): Promise<void> {
  return write(async () => {
    const text = await fs.readFile(configFile).then(
      (bytes) => decodeText(bytes),
      () => null,
    );
    let existing: unknown;
    if (text !== null) {
      try {
        existing = JSON.parse(text);
      } catch {
        await fs.writeFile(`${configFile}.invalid`, text, { mode: OWNER_ONLY }).catch(() => {});
      }
    }
    const kept = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
    await writeJsonAtomic(configFile, { ...kept, ...config });
  });
}
