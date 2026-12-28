export type BuiltInSourceId =
  | "fitgirl"
  | "yts"
  | "eztv"
  | "nyaa"
  | "subsplease"
  | "tpb-movies"
  | "tpb-tv"
  | "bittorrented";

// An indexer the user added in config.json is a source with an id of its own,
// built from the name they gave it (see config/indexers.ts), so an id is a
// built-in or any other string. The `string & {}` half keeps the built-in names in completion.
export type SourceId = BuiltInSourceId | (string & {});

export const CUSTOM_SOURCE_PREFIX = "custom:";

// What a row is told apart by when it has no info hash yet (see link below).
// No info hash starts like this, so the two are never mistaken for each other.
export const LINK_KEY = "link:";

export type SourceGroup = "Games" | "Movies" | "TV" | "Anime";

export interface TorrentResult {
  infoHash: string;
  name: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  numFiles?: number;
  source: SourceId;
  magnet: string;
  added?: number;
  description?: string;
  // Identifier for an optional description request to this row's source.
  descriptionId?: string;
  // Set by a source whose rows differ, some carrying swarm counts and some
  // not. It overrides the source's reportsHealth for this one row.
  healthKnown?: boolean;
  // The address of the row's own .torrent file, set when the source attaches
  // one and gives no magnet link. The row is added through it, and it is read
  // only then (readTorrentLink in torrentFile.ts): at the site, fetching it can
  // count as a download. Such a row has an empty magnet (until another source's
  // row for the same torrent lends it one, see ui/dedupe.ts), and where the
  // source gave no info hash either, infoHash is LINK_KEY and a digest of this
  // address. It can hold the user's key, so it is never shown.
  link?: string;
}

export interface SearchOptions {
  signal?: AbortSignal;
}

export interface Source {
  id: SourceId;
  label: string;
  // The category tabs a source feeds. Most sources belong to one; a general
  // index can feed several. A source with none shows under the All tab only.
  groups?: readonly SourceGroup[];
  homepage: string;
  // True when the source returns real swarm counts. False when its feed has
  // none, so seeders: 0 means unknown, not dead (the alive-only filter must
  // never drop those rows).
  reportsHealth: boolean;
  search(query: string, opts?: SearchOptions): Promise<TorrentResult[]>;
  getDescription?(result: TorrentResult, opts?: SearchOptions): Promise<string | undefined>;
}
