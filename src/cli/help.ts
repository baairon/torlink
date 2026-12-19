import { configFile } from "../config/paths";

// `torlnk --help` is one screen: commands and flags, each a label and a
// fragment in two columns, with nothing to read through. What needs more room
// is a topic, opened with `torlnk help <topic>` or by asking a command for
// help (`torlnk serve --help`). Every page keeps to the same two columns and
// to 80 columns wide.
export const HELP_TEXT = `torlink, terminal-native torrent search

usage
  torlnk                   open the search TUI
  torlnk "magnet:?xt=..."  start a download on launch (quote the link)
  torlnk <file>.torrent    open a .torrent file on launch
  torlnk search <query>    print search results as JSON
  torlnk seed <path>       share files you already have
  torlnk watch <dir>       download torrents dropped into <dir>
  torlnk serve             HTTP add API on :9161
  torlnk files             serve downloads over HTTP on :9160
  torlnk attach            TUI in a persistent tmux session (ctrl-b d detaches)
  torlnk update            update to the latest release, restart any daemon
  torlnk --version         print the version

in the TUI
  keys                     type to search every source at once, enter to run,
                           arrows to move, d to download, ? for the rest
  already open             a magnet or .torrent passed to torlnk is added to
                           that window

flags
  --category <name>        search: games, movies, tv or anime
  --timeout <dur>          search: cap the whole search (default 45s)
  --to <dir>               watch, serve: where files land
  --seed-time <dur>        seed, watch, serve: stop seeding a torrent that long
                           after it finishes (1h, 30m, 90s, 2d)
  --delete-files           with --seed-time: delete the files too
  --daemon                 seed, watch, serve, files: run in the background
  --port <n>               serve, files: default 9161, 9160
  --host <addr>            serve, files: default 127.0.0.1
  --token <secret>         serve, files: needed for a public --host
  --dir <dir>              files: folder to serve
  --no-playlist            TUI, watch, serve: no playlist.m3u for finished
                           downloads (or TORLINK_NO_PLAYLIST=1)
  --interface <name|ip>    bind every connection to one interface (a VPN)
  --peer-port <n>          fixed listen port, the one to forward
  --dht-port <n>           fixed DHT port
  --force                  update: even when already current

more
  torlnk help <command>    search, seed, watch, serve or files in detail
  torlnk help network      binding to a VPN or interface
  torlnk help config       your own indexers, square corners, seasonal splash
`;

// Rows that several commands share, written once.
const SEED_LIMIT = `  --seed-time <dur>        stop seeding a torrent that long after it finishes
                           (1h, 30m, 90s, 2d); files are kept
  --delete-files           with --seed-time, also delete the downloaded data`;

const DAEMON = `  --daemon                 run in the background, so you can log out and it
                           keeps running; prints the pid and log path`;

const NO_PLAYLIST = `  --no-playlist            skip the playlist.m3u (or set TORLINK_NO_PLAYLIST=1)`;

const NETWORK_FLAGS = `  network flags            --interface, --peer-port, --dht-port: torlnk help
                           network`;

const PLAYLISTS = `playlists
  playlist.m3u             written to each folder of a finished download
                           holding 2 or more audio or video files, in natural
                           filename order
  existing playlists       kept`;

export const HELP_TOPICS = {
  search: `torlnk search <query>

flags
  --category <name>        games, movies, tv or anime
  --timeout <dur>          cap the whole search (default 45s; 20s, 2m)
  --interface <name|ip>    bind the search to one interface: torlnk help
                           network

output
  stdout                   one JSON document, with a report per source under
                           "sources"
  past --timeout           a source is reported with code "timeout" and the
                           others still print
  exit 1                   only when no source answered
`,
  seed: `torlnk seed <path>

  torlnk seed ./album      turns the folder into a torrent, saves album.torrent
                           next to it, prints the magnet and starts sharing

flags
${SEED_LIMIT}
${DAEMON}
${NETWORK_FLAGS}
`,
  watch: `torlnk watch <dir>

  drop into <dir>          a .torrent, or a .magnet/.txt holding a magnet, an
                           info hash or a link to a .torrent
  each one                 downloads, then seeds
  handled files            move to <dir>/.processed (or /.failed)

flags
  --to <dir>               where files land
${SEED_LIMIT}
${DAEMON}
${NO_PLAYLIST}
${NETWORK_FLAGS}

${PLAYLISTS}
`,
  serve: `torlnk serve

api
  POST /add                {"magnet":"..."}     a magnet or info hash
                           {"torrent":"<b64>"}  base64 or a data: URI
                           {"link":"..."}       the "link" a search row printed
                           "seedTime":"30d"     optional, that torrent's own
                                                seed limit (0 = never stop)
  POST /control            {"id":"...","action":"pause"}
                           actions: pause, resume, start-seed, stop-seed,
                           remove, delete, seed-time
                           seed-time takes "seedTime":"30d" ("" = inherit)
  GET  /downloads          active downloads and seeds; a download's "metadata"
                           is true once the torrent's own metadata is in, and
                           "totalBytes" is null until then
  GET  /health             liveness (no auth)
  GET  /network            address, online, listen port, incoming peers
  POST /network            {"interface":..,"peerPort":..,"dhtPort":..}
                           changes them in place, no restart; null clears a
                           field

flags
  --port <n>               default 9161
  --host <addr>            default 127.0.0.1
  --token <secret>         needed for a public --host (or TORLINK_API_TOKEN)
  --to <dir>               where files land
${SEED_LIMIT}
  per torrent              a "seedTime" set over the api wins over --seed-time
${DAEMON}
${NO_PLAYLIST}
${NETWORK_FLAGS}

${PLAYLISTS}
`,
  files: `torlnk files

api (read-only)
  GET /                    list the folder (JSON)
  GET /<path>              stream a file (supports Range for seeking and
                           resuming)

flags
  --port <n>               default 9160
  --host <addr>            default 127.0.0.1
  --token <secret>         needed for a public --host (or TORLINK_FILES_TOKEN)
  --dir <dir>              folder to serve (default: your downloads folder)
${DAEMON}
`,
  network: `network, binding to a VPN or interface

flags (TUI, seed, watch, serve; search takes --interface only)
  --interface <name|ip>    bind every peer, tracker, DHT and search socket to
                           one interface (wg0, tun0, NordLynx, utun4) or its
                           IPv4 address
  --peer-port <n>          fixed TCP/uTP listen port, the one to forward for
                           incoming peers (random otherwise)
  --dht-port <n>           fixed DHT UDP port (must differ from --peer-port)
  environment              TORLINK_INTERFACE, TORLINK_PEER_PORT,
                           TORLINK_DHT_PORT; flags win

bound to an interface
  it drops                 downloads and seeds pause instead of taking another
                           route, and resume on their own when it is back, on
                           its new address if that changed
  stays off                UPnP, NAT-PMP and WebRTC peers: whoever owns the
                           interface's gateway owns the port map
  not bound                DNS lookups (the OS resolver) and the git/npm
                           processes torlnk update spawns
  IPv6                     no, IPv4 only
  Linux, macOS             sets the source address, so use a VPN that routes
                           all traffic (a full tunnel, the usual default)
  Windows                  also pins the exit interface
  loopback indexers        one of yours at 127.0.0.1 or localhost is reached
                           directly while the interface is up; nothing sent
                           there leaves this machine
  torlnk update            a daemon it restarts keeps its flags, not its
                           environment
  torlnk serve             GET /network reads the state, POST /network changes
                           it in place: torlnk help serve
`,
  config: `config, torlink's config file

  ${configFile}
  edits                    apply on the next start
  "corners": "square"      square box corners in the TUI, in place of round
  "seasonal": false        a plain splash all year, no snow from December 7 to
                           January 10
  "indexers": [...]        your own search feeds, beside the built-in sources
                           in the TUI and torlnk search

indexers
  {"indexers": [{"name": "mine", "url": "https://host/search?q={query}",
                 "categories": ["movies", "tv"]}]}
  name                     the tag its results carry
  url                      any address that answers a search with an RSS or
                           Atom feed; {query} becomes what you searched for,
                           and the rest (a key, a category filter) is sent as
                           written
  categories               the tabs it feeds (games, movies, tv, anime); with
                           none it shows under All only
  a row needs              a magnet link, its .torrent file (an enclosure, or a
                           link ending in .torrent) or an info hash
  also read                seeders, leechers and size, when the feed carries
                           them
  .torrent files           fetched only when you add the row
  private torrents         keep to their own trackers, with no DHT, peer
                           exchange or local discovery; a tracker's refusal
                           shows on the row
  client lists             torlink announces as itself (torlink/<version>, peer
                           ID -TK), and a tracker that only lets listed clients
                           in will refuse it
  keys                     an indexer's url, a row's "link" and a private
                           magnet can hold yours; torlnk search prints them,
                           so keep its output to yourself
  logins                   torlink never signs in: a site that needs one goes
                           behind something of yours that holds it and answers
                           at a URL, on this machine or another
  torlnk search            reports each indexer's rows as "read" and "skipped",
                           prints why an entry was left out, and gives a row
                           added through its .torrent file a "link" where the
                           magnet would be
`,
};

export type HelpTopic = keyof typeof HELP_TOPICS;

export function isHelpTopic(name: string): name is HelpTopic {
  return Object.prototype.hasOwnProperty.call(HELP_TOPICS, name);
}

export function helpText(topic?: HelpTopic): string {
  return topic ? HELP_TOPICS[topic] : HELP_TEXT;
}
