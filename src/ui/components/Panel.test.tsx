import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "ink";
import type { ReactNode } from "react";
import type { Config } from "../../config/config";
import { StoreContext } from "../store";
import { makeTestStore, renderUI, type RenderedUI } from "../testHarness";
import { HelpOverlay } from "./HelpOverlay";
import { Panel } from "./Panel";

const ROUND: Config = { downloadDir: "~/Downloads/torlink", trackers: [] };
const SQUARE: Config = { ...ROUND, corners: "square" };

let ui: RenderedUI | undefined;

afterEach(() => {
  ui?.unmount();
  ui = undefined;
});

function inStore(config: Config, node: ReactNode): RenderedUI {
  return renderUI(
    <StoreContext.Provider value={makeTestStore({ config })}>{node}</StoreContext.Provider>,
  );
}

const panel = (
  <Panel title="results" width={24}>
    <Text>content</Text>
  </Panel>
);

function lines(frame: string): string[] {
  return frame
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(Boolean);
}

describe("box corners", () => {
  it("draws a panel with round corners by default", async () => {
    ui = inStore(ROUND, panel);

    await vi.waitFor(() => expect(ui!.frame()).toContain("content"));
    const drawn = lines(ui.frame());
    expect(drawn[0]).toMatch(/^╭─ Results ─+╮$/);
    expect(drawn.at(-1)).toMatch(/^╰─+╯$/);
  });

  it("draws all four corners square when the config asks for it", async () => {
    ui = inStore(SQUARE, panel);

    await vi.waitFor(() => expect(ui!.frame()).toContain("content"));
    const drawn = lines(ui.frame());
    expect(drawn[0]).toMatch(/^┌─ Results ─+┐$/);
    expect(drawn.at(-1)).toMatch(/^└─+┘$/);
    expect(ui.frame()).not.toMatch(/[╭╮╰╯]/);
  });

  it("keeps a panel drawn outside a store round", async () => {
    ui = renderUI(panel);

    await vi.waitFor(() => expect(ui!.frame()).toContain("content"));
    expect(lines(ui.frame())[0]).toMatch(/^╭─ Results ─+╮$/);
  });

  it("gives the help card the same corners", async () => {
    ui = inStore(ROUND, <HelpOverlay />);
    await vi.waitFor(() => expect(ui!.frame()).toContain("Keyboard"));
    expect(ui.frame()).toMatch(/╭─+╮/);
    ui.unmount();

    ui = inStore(SQUARE, <HelpOverlay />);
    await vi.waitFor(() => expect(ui!.frame()).toContain("Keyboard"));
    expect(ui.frame()).toMatch(/┌─+┐/);
    expect(ui.frame()).toMatch(/└─+┘/);
    expect(ui.frame()).not.toMatch(/[╭╮╰╯]/);
  });
});
