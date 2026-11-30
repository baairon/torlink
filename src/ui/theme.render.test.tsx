import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "ink";
import { renderUI } from "./testHarness";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function themeComponents(theme: string) {
  vi.stubEnv("TORLINK_THEME", theme);
  vi.resetModules();
  const [{ Panel }, { Logo }, { ProgressBar }] = await Promise.all([
    import("./components/Panel"),
    import("./components/Logo"),
    import("./components/ProgressBar"),
  ]);
  return { Panel, Logo, ProgressBar };
}

describe("theme rendering", () => {
  it("uses square panel corners", async () => {
    const { Panel } = await themeComponents("ansi");
    const ui = renderUI(
      <Panel title="results" width={24}>
        <Text>content</Text>
      </Panel>,
    );

    await vi.waitFor(() =>
      expect(ui.frame().split("\n")[0]).toMatch(/^┌─ Results ─+┐$/),
    );
    expect(ui.frame()).toContain("└");
    ui.unmount();
  });

  it("renders an ANSI wordmark gradient without truecolor escapes", async () => {
    const { Logo, ProgressBar } = await themeComponents("ansi");
    const logo = renderUI(<Logo />);
    const progress = renderUI(<ProgressBar pct={60} width={10} animate />);

    expect(logo.rawFrame()).not.toContain("[38;2;");
    expect(new Set(logo.rawFrame().match(/\[(?:3[45]|9[057])m/g) ?? []).size).toBeGreaterThan(2);
    expect(progress.rawFrame()).not.toContain("[38;2;");
    expect(progress.frame()).toContain("██████░░░░");
    logo.unmount();
    progress.unmount();
  });

  it.each(["default", "ocean", "forest", "sunset"])(
    "renders the %s wordmark with a multi-colour static gradient",
    async (theme) => {
      const { Logo } = await themeComponents(theme);
      const logo = renderUI(<Logo />);

      await vi.waitFor(() =>
        expect(new Set(logo.rawFrame().match(/\[38;2;[0-9;]+m/g) ?? []).size).toBeGreaterThan(5),
      );
      logo.unmount();
    },
  );
});
