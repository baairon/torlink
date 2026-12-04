import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJsonAtomic } from "./atomic";

describe("writeJsonAtomic", () => {
  it("writes the data whole, replacing what was there", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-atomic-"));
    try {
      const file = path.join(dir, "nested", "config.json");
      await writeJsonAtomic(file, { indexers: [1] });
      await writeJsonAtomic(file, { indexers: [] });
      expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ indexers: [] });
      expect(await fs.readdir(path.dirname(file))).toEqual(["config.json"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // Windows has no owner, group and other bits to read back.
  it.skipIf(process.platform === "win32")("leaves a file only its owner can read", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-atomic-"));
    try {
      const file = path.join(dir, "config.json");
      await writeJsonAtomic(file, { indexers: [] });
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
