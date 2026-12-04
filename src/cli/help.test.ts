import { describe, expect, it } from "vitest";
import { configFile } from "../config/paths";
import { parseCliArgs } from "./args";
import { HELP_TEXT, HELP_TOPICS, helpText, type HelpTopic } from "./help";

const topics = Object.keys(HELP_TOPICS) as HelpTopic[];
const pages = [HELP_TEXT, ...topics.map((t) => HELP_TOPICS[t])];

describe("help pages", () => {
  it("keeps the card to one screen", () => {
    expect(HELP_TEXT.trimEnd().split("\n").length).toBeLessThanOrEqual(48);
  });

  it("keeps every line within 80 columns", () => {
    // The config file's path is as long as this machine makes it.
    const wide = pages.flatMap((p) => p.split("\n")).filter((l) => l.length > 80 && !l.includes(configFile));
    expect(wide).toEqual([]);
  });

  it("names every flag and every topic on the card", () => {
    for (const flag of [
      "--category",
      "--timeout",
      "--to",
      "--seed-time",
      "--delete-files",
      "--daemon",
      "--port",
      "--host",
      "--token",
      "--dir",
      "--no-playlist",
      "--interface",
      "--peer-port",
      "--dht-port",
      "--force",
      "--version",
    ]) {
      expect(HELP_TEXT).toMatch(new RegExp(`\\s${flag}\\s`));
    }
    const more = HELP_TEXT.slice(HELP_TEXT.indexOf("\nmore\n"));
    for (const topic of topics) expect(more).toMatch(new RegExp(`\\b${topic}\\b`));
  });

  it("prints where the config file is", () => {
    expect(HELP_TOPICS.config).toContain(configFile);
  });
});

describe("asking for help", () => {
  it("opens the card with no topic", () => {
    expect(parseCliArgs(["help"])).toEqual({ kind: "help" });
    expect(helpText()).toBe(HELP_TEXT);
  });

  it("opens a topic by name", () => {
    for (const topic of topics) {
      expect(parseCliArgs(["help", topic])).toEqual({ kind: "help", topic });
      expect(helpText(topic)).toBe(HELP_TOPICS[topic]);
    }
  });

  it("opens a command's page when the command is asked for help, instead of running it", () => {
    expect(parseCliArgs(["serve", "--help"])).toEqual({ kind: "help", topic: "serve" });
    expect(parseCliArgs(["serve", "--port", "9161", "--help"])).toEqual({ kind: "help", topic: "serve" });
    expect(parseCliArgs(["watch", "-h"])).toEqual({ kind: "help", topic: "watch" });
    expect(parseCliArgs(["seed", "-h"])).toEqual({ kind: "help", topic: "seed" });
  });

  it("falls back to the card for a command with no page of its own", () => {
    expect(parseCliArgs(["attach", "--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["update", "-h"])).toEqual({ kind: "help" });
  });

  it("refuses a topic it does not have", () => {
    expect(parseCliArgs(["help", "nope"])).toEqual({ kind: "invalid", arg: "help (no topic 'nope')" });
    expect(parseCliArgs(["help", "constructor"]).kind).toBe("invalid");
  });
});
