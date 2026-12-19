declare module "webtorrent" {
  import type { EventEmitter } from "node:events";

  interface TorrentFile {
    name: string;
    path: string;
    length: number;
  }

  interface Wire {
    // tcpIncoming, tcpOutgoing, utpIncoming, utpOutgoing, webrtc, webSeed
    type: string;
    // Sent to the peer as written; `v` is the client's name.
    extendedHandshake: Record<string, unknown>;
  }

  // The part of a torrent's peer discovery the engine reaches for on its way
  // out and at its finish (announceStop and muteRepeatCompleted in
  // download/engine.ts). Absent until the torrent starts looking for peers.
  interface Discovery {
    complete(): void;
    tracker?: { stop(): void };
  }

  interface Torrent extends EventEmitter {
    infoHash: string;
    magnetURI: string;
    torrentFile: Uint8Array;
    ready: boolean;
    name: string;
    length: number;
    downloaded: number;
    uploaded: number;
    // Payload bytes taken from peers since this start.
    received: number;
    discovery?: Discovery;
    downloadSpeed: number;
    uploadSpeed: number;
    progress: number;
    numPeers: number;
    timeRemaining: number;
    done: boolean;
    paused: boolean;
    path: string;
    files: TorrentFile[];
    wires: Wire[];
    // BEP 27: true once the metadata, or the option below, says so.
    private?: boolean;
    pause(): void;
    resume(): void;
    addPeer(peer: string): boolean;
    // When each file was last modified, in `files` order; a missing file's
    // entry is undefined.
    getFileModtimes(cb: (err: Error | null, times: (number | undefined)[]) => void): void;
    destroy(cb?: (err?: Error) => void): void;
  }

  interface TorrentOptions {
    path?: string;
    announce?: string[];
    // Overrides the torrent's own flag: no DHT and no peer exchange for it.
    private?: boolean;
    // What getFileModtimes gave when the torrent was last whole. While every
    // file still matches, the data on disk is taken as it is, not hashed.
    fileModtimes?: number[];
  }

  interface WebTorrentOptions {
    // 20 bytes; a string is read as hex.
    peerId?: Uint8Array;
    userAgent?: string;
    maxConns?: number;
    dht?: boolean;
    utp?: boolean;
    tracker?: boolean | { wrtc?: boolean };
    torrentPort?: number;
    dhtPort?: number;
    lsd?: boolean;
    natPmp?: boolean;
    natUpnp?: boolean | "permanent";
    secure?: 0 | 1 | 2;
  }

  class WebTorrent extends EventEmitter {
    constructor(opts?: WebTorrentOptions);
    readonly torrents: Torrent[];
    readonly downloadSpeed: number;
    readonly uploadSpeed: number;
    readonly torrentPort: number;
    readonly listening: boolean;
    readonly destroyed: boolean;
    add(
      torrentId: string,
      opts?: TorrentOptions,
      cb?: (torrent: Torrent) => void,
    ): Torrent;
    seed(
      input: string | string[],
      opts?: TorrentOptions,
      cb?: (torrent: Torrent) => void,
    ): Torrent;
    get(torrentId: string): Torrent | null;
    remove(torrentId: string, cb?: (err?: Error) => void): void;
    destroy(cb?: (err?: Error) => void): void;
  }

  export default WebTorrent;
  export type { Torrent, TorrentFile, Wire };
}
