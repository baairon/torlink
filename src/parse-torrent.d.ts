declare module "parse-torrent" {
  interface ParsedTorrent {
    infoHash: string;
    name?: string;
    announce?: string[];
    // BEP 27, present only when the info dictionary carries the key.
    private?: boolean;
  }
  export default function parseTorrent(
    torrentId: Uint8Array | string,
  ): Promise<ParsedTorrent>;
}
