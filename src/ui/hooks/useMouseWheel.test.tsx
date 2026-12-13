import { afterEach, describe, expect, it, vi } from "vitest";
import { useInput } from "ink";
import { renderUI, type RenderedUI } from "../testHarness";
import { translateMouse, useMouseWheel } from "./useMouseWheel";

const WHEEL_UP = "\x1b[<64;10;5M";
const WHEEL_DOWN = "\x1b[<65;10;5M";
const CLICK = "\x1b[<0;10;5M\x1b[<0;10;5m";

let ui: RenderedUI | null = null;
afterEach(() => {
  ui?.unmount();
  ui = null;
});

// What every list in the app sees: the keys, as useInput hands them over.
function Probe({ seen }: { seen: string[] }) {
  useMouseWheel();
  useInput((input, key) => {
    seen.push(key.upArrow ? "up" : key.downArrow ? "down" : key.escape ? "esc" : input);
  });
  return null;
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 25));

describe("translateMouse", () => {
  it("turns the wheel into arrow keys", () => {
    expect(translateMouse(WHEEL_UP)).toBe("\x1b[A");
    expect(translateMouse(WHEEL_DOWN)).toBe("\x1b[B");
    expect(translateMouse(`${WHEEL_DOWN}${WHEEL_DOWN}`)).toBe("\x1b[B\x1b[B");
  });

  it("still scrolls with shift, alt or ctrl held", () => {
    expect(translateMouse("\x1b[<69;1;1M")).toBe("\x1b[B");
    expect(translateMouse("\x1b[<80;1;1M")).toBe("\x1b[A");
  });

  it("drops every other mouse report: clicks, releases, drags, sideways scroll", () => {
    expect(translateMouse(CLICK)).toBe("");
    expect(translateMouse("\x1b[<32;3;3M")).toBe("");
    expect(translateMouse("\x1b[<66;1;1M\x1b[<67;1;1M")).toBe("");
  });

  it("leaves keys and text alone", () => {
    expect(translateMouse("abc\x1b[A\x1b\r")).toBe("abc\x1b[A\x1b\r");
    expect(translateMouse(`a${WHEEL_DOWN}b`)).toBe("a\x1b[Bb");
  });
});

describe("useMouseWheel", () => {
  it("scrolls: the wheel reaches key handlers as arrows", async () => {
    const seen: string[] = [];
    ui = renderUI(<Probe seen={seen} />);
    ui.press(WHEEL_DOWN);
    await tick();
    ui.press(WHEEL_UP);
    await vi.waitFor(() => expect(seen).toEqual(["down", "up"]));
  });

  it("keeps clicks out of key handlers", async () => {
    const seen: string[] = [];
    ui = renderUI(<Probe seen={seen} />);
    ui.press(CLICK);
    await tick();
    ui.press("x");
    await vi.waitFor(() => expect(seen).toEqual(["x"]));
  });

  it("puts a report split across two reads back together", async () => {
    const seen: string[] = [];
    ui = renderUI(<Probe seen={seen} />);
    ui.press("\x1b[<65;10");
    await tick();
    ui.press(";5M");
    await vi.waitFor(() => expect(seen).toEqual(["down"]));
  });

  it("does not hold back a lone escape", async () => {
    const seen: string[] = [];
    ui = renderUI(<Probe seen={seen} />);
    ui.press("\x1b");
    await vi.waitFor(() => expect(seen).toEqual(["esc"]));
  });
});
