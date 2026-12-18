import { bittorrented } from "./bittorrented";
import { eztv } from "./eztv";
import { fitgirl } from "./fitgirl";
import { nnmclubMovies, nnmclubTv } from "./nnmclub";
import { nyaa } from "./nyaa";
import { subsplease } from "./subsplease";
import { tpbMovies, tpbTv } from "./piratebay";
import { yts } from "./yts";
import type { Source, SourceGroup, SourceId } from "./types";

const BUILT_IN: readonly Source[] = [
  fitgirl,
  yts,
  tpbMovies,
  nnmclubMovies,
  eztv,
  tpbTv,
  nnmclubTv,
  nyaa,
  subsplease,
  bittorrented,
];

// The built-in list, then the indexers the user added in config.json. One array,
// filled in place at startup before anything searches, so every reader of
// SOURCES sees the same list without being handed it.
const all: Source[] = [...BUILT_IN];

export const SOURCES: readonly Source[] = all;

export function setCustomSources(custom: readonly Source[]): void {
  all.length = BUILT_IN.length;
  all.push(...custom);
}

export const DEFAULT_SOURCE: Source = SOURCES[0]!;

export function getSource(id: SourceId): Source {
  return SOURCES.find((s) => s.id === id) ?? DEFAULT_SOURCE;
}

const GROUP_ORDER: readonly SourceGroup[] = ["Games", "Movies", "TV", "Anime"];

export function sourcesByGroup(): { group: SourceGroup; sources: Source[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    sources: SOURCES.filter((s) => s.groups?.includes(group)),
  })).filter((g) => g.sources.length > 0);
}
