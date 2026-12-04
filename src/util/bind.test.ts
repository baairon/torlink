import dgram from "node:dgram";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  allowLocal,
  bindAddress,
  clearBindAddress,
  interfaceNames,
  localhostAsAddress,
  resolveInterface,
  setBindAddress,
  uninstallBindShim,
  unroutableAddress,
  type InterfaceTable,
} from "./bind";

function v4(address: string, internal = false): os.NetworkInterfaceInfo {
  return { address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal, cidr: `${address}/24` };
}
function v6(address: string, scopeid = 0): os.NetworkInterfaceInfo {
  return { address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/64`, scopeid };
}

const TABLE: InterfaceTable = {
  lo: [v4("127.0.0.1", true)],
  eth0: [v4("192.168.1.20"), v6("fe80::1", 2)],
  wg0: [v6("fd00::2"), v4("10.2.0.2")],
  NordLynx: [v4("10.5.0.2")],
  tun1: [v6("fd00::9")],
};

describe("resolveInterface", () => {
  it("takes the first IPv4 address of a named interface, whatever order the OS lists them in", () => {
    expect(resolveInterface("wg0", TABLE)).toEqual({ address: "10.2.0.2", iface: "wg0" });
    expect(resolveInterface("eth0", TABLE)).toEqual({ address: "192.168.1.20", iface: "eth0" });
  });
  it("matches a name without case, the way Windows adapters are named", () => {
    expect(resolveInterface("nordlynx", TABLE)).toEqual({ address: "10.5.0.2", iface: "NordLynx" });
  });
  it("finds an IPv4 literal on whichever interface has it", () => {
    expect(resolveInterface("10.2.0.2", TABLE)).toEqual({ address: "10.2.0.2", iface: "wg0" });
    expect(resolveInterface("127.0.0.1", TABLE)).toEqual({ address: "127.0.0.1", iface: "lo" });
    expect(resolveInterface("10.9.9.9", TABLE)).toBeNull();
  });
  it("is down when the interface is missing, blank, or has no IPv4 address", () => {
    expect(resolveInterface("tun0", TABLE)).toBeNull();
    expect(resolveInterface("  ", TABLE)).toBeNull();
    expect(resolveInterface("tun1", TABLE)).toBeNull();
  });
  it("lists the interface names for a hint", () => {
    expect(interfaceNames(TABLE)).toEqual(["NordLynx", "eth0", "lo", "tun1", "wg0"]);
  });
});

describe("unroutableAddress", () => {
  it("never picks an address this host has, whichever documentation range a container sits in", () => {
    expect(unroutableAddress(TABLE)).toBe("192.0.2.1");
    expect(unroutableAddress({ eth0: [v4("192.0.2.1")] })).toBe("198.51.100.1");
    expect(unroutableAddress({ eth0: [v4("192.0.2.1")], eth1: [v4("198.51.100.1")] })).toBe("203.0.113.1");
  });
});

// The shim rewrites Node's own prototypes, so every case runs on real sockets
// over loopback and puts the prototypes back afterwards.
describe("bind shim", () => {
  afterEach(() => uninstallBindShim());

  const listen = (server: net.Server, ...args: unknown[]): Promise<net.AddressInfo> =>
    new Promise((resolve) => {
      (server.listen as (...a: unknown[]) => void)(...args, () => resolve(server.address() as net.AddressInfo));
    });
  const close = (server: net.Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));
  const bound = (socket: dgram.Socket, ...args: unknown[]): Promise<string> =>
    new Promise((resolve, reject) => {
      socket.once("error", reject);
      (socket.bind as (...a: unknown[]) => void)(...args, () => resolve(socket.address().address));
    });

  it("binds a server that names no host, and leaves one that does alone", async () => {
    setBindAddress("127.0.0.1");
    const a = net.createServer();
    expect((await listen(a, 0)).address).toBe("127.0.0.1");
    await close(a);
    const b = net.createServer();
    expect((await listen(b, { port: 0 })).address).toBe("127.0.0.1");
    await close(b);
    const c = net.createServer();
    expect((await listen(c, 0, "0.0.0.0")).address).toBe("0.0.0.0");
    await close(c);
  });

  it("gives outgoing connections and fetch the bound local address, and fails them closed while down", async () => {
    setBindAddress("127.0.0.1");
    const server = http.createServer((_req, res) => res.end("ok"));
    const { port } = await listen(server, 0);
    const socket = net.connect(port, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    expect(socket.localAddress).toBe("127.0.0.1");
    socket.destroy();
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.ok).toBe(true);

    setBindAddress(null);
    expect(bindAddress()).toBeNull();
    const code = await fetch(`http://127.0.0.1:${port}/`).then(
      () => "ok",
      (e: { cause?: { code?: string } }) => e.cause?.code,
    );
    expect(code).toBe("EADDRNOTAVAIL");
    await close(server);
  });

  it("never overrides a localAddress the caller chose", async () => {
    setBindAddress("127.0.0.2");
    const server = net.createServer();
    const { port } = await listen(server, 0, "127.0.0.1");
    const socket = net.connect({ port, host: "127.0.0.1", localAddress: "127.0.0.1" });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    expect(socket.localAddress).toBe("127.0.0.1");
    socket.destroy();
    await close(server);
  });

  it("binds UDP sockets in every form a dependency uses", async () => {
    setBindAddress("127.0.0.1");
    const a = dgram.createSocket("udp4");
    expect(await bound(a)).toBe("127.0.0.1");
    a.close();
    const b = dgram.createSocket("udp4");
    expect(await bound(b, 0)).toBe("127.0.0.1");
    b.close();
    // k-rpc-socket: bind(port, undefined, cb)
    const c = dgram.createSocket("udp4");
    expect(await bound(c, 0, undefined)).toBe("127.0.0.1");
    c.close();
    // Node's implicit bind inside send()
    const d = dgram.createSocket("udp4");
    await new Promise<void>((resolve, reject) => d.send(Buffer.from("x"), 9, "127.0.0.1", (err) => (err ? reject(err) : resolve())));
    expect(d.address().address).toBe("127.0.0.1");
    d.close();
    const e = dgram.createSocket("udp4");
    expect(await bound(e, 0, "0.0.0.0")).toBe("0.0.0.0");
    e.close();
  });

  it("fails a UDP bind closed while the interface is down", async () => {
    setBindAddress(null);
    const socket = dgram.createSocket("udp4");
    const code = await bound(socket).then(
      () => "bound",
      (e: { code?: string }) => e.code,
    );
    expect(code).toBe("EADDRNOTAVAIL");
    socket.close();
  });

  // Bound to an address this host does not have, so a connection the shim
  // binds fails and one it leaves alone goes through: the two are told apart
  // without needing a second local address.
  it("leaves a listed local destination unbound while up, and nothing else", async () => {
    // A new connection each time: fetch would reuse one it already has open.
    const dial = (port: number): Promise<string | undefined> =>
      new Promise((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.once("connect", () => resolve("ok"));
        socket.once("error", (e: NodeJS.ErrnoException) => resolve(e.code));
        socket.once("close", () => socket.destroy());
        socket.once("connect", () => socket.destroy());
      });
    const server = http.createServer((_req, res) => res.end("ok"));
    const other = net.createServer((socket) => socket.destroy());
    const { port } = await listen(server, 0, "127.0.0.1");
    const { port: unlisted } = await listen(other, 0, "127.0.0.1");

    setBindAddress(unroutableAddress());
    expect(await dial(port)).toBe("EADDRNOTAVAIL");
    expect(allowLocal(`http://127.0.0.1:${port}/api?q={query}`)).toBe(true);
    expect(await dial(port)).toBe("ok");
    // fetch hands the socket its port as text; it is the same destination.
    const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { Connection: "close" } });
    expect(await res.text()).toBe("ok");
    // By exact port: another service on this machine is still bound.
    expect(await dial(unlisted)).toBe("EADDRNOTAVAIL");

    // Down, a new connection fails closed like everything else.
    setBindAddress(null);
    expect(await dial(port)).toBe("EADDRNOTAVAIL");

    // The list does not outlive the shim.
    uninstallBindShim();
    setBindAddress(unroutableAddress());
    expect(await dial(port)).toBe("EADDRNOTAVAIL");
    server.closeAllConnections();
    await close(server);
    await close(other);
  });

  it("lists only a loopback address, written out or as localhost", () => {
    expect(allowLocal("http://127.0.0.1/api")).toBe(true);
    expect(allowLocal("https://127.8.9.10:9117/api")).toBe(true);
    expect(allowLocal("http://[::1]:8080/api")).toBe(true);
    expect(allowLocal("http://localhost:9117/api")).toBe(true);
    for (const url of [
      "http://localhost.example.org:9117/api",
      "http://127.0.0.1.example.org/api",
      "http://10.0.0.5:9117/api",
      "http://192.168.1.20/api",
      "http://0.0.0.0:9117/api",
      "not an address",
    ]) {
      expect(allowLocal(url), url).toBe(false);
    }
  });

  it("clears back to pass-through and restores the prototypes on uninstall", async () => {
    setBindAddress("127.0.0.1");
    clearBindAddress();
    expect(bindAddress()).toBeUndefined();
    const a = net.createServer();
    expect((await listen(a, 0)).address).not.toBe("127.0.0.1");
    await close(a);

    setBindAddress("127.0.0.1");
    uninstallBindShim();
    const b = net.createServer();
    expect((await listen(b, 0)).address).not.toBe("127.0.0.1");
    await close(b);
  });
});

describe("localhostAsAddress", () => {
  afterEach(() => uninstallBindShim());

  it("leaves the address as written while no interface is bound", () => {
    expect(localhostAsAddress("http://localhost:9117/api")).toBe("http://localhost:9117/api");
  });

  it("writes localhost as the loopback address while one is bound, up or down", () => {
    for (const address of ["127.0.0.1", null]) {
      setBindAddress(address);
      expect(localhostAsAddress("http://localhost:9117/api?q={query}&t=search")).toBe(
        "http://127.0.0.1:9117/api?q={query}&t=search",
      );
    }
    expect(localhostAsAddress("https://LOCALHOST/x")).toBe("https://127.0.0.1/x");
    expect(localhostAsAddress("http://localhost")).toBe("http://127.0.0.1");
    expect(localhostAsAddress("http://me:pw@localhost:1/x")).toBe("http://me:pw@127.0.0.1:1/x");
    for (const url of [
      "http://localhost.example.org/x",
      "http://notlocalhost:1/x",
      "http://index.example/localhost",
      "http://index.example/?next=http://localhost/",
      "magnet:?xt=urn:btih:localhost",
    ]) {
      expect(localhostAsAddress(url)).toBe(url);
    }
  });
});
