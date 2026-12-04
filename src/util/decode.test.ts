import { describe, expect, it } from "vitest";
import { decodeText } from "./decode";

const JSON_TEXT = '{"indexers": []}';
// "Привет" as windows-1251 writes it.
const CP1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);

describe("decodeText", () => {
  it("reads UTF-8, with or without a byte order mark in front", () => {
    expect(decodeText(Buffer.from(JSON_TEXT))).toBe(JSON_TEXT);
    expect(decodeText(Buffer.from(`﻿${JSON_TEXT}`))).toBe(JSON_TEXT);
    expect(decodeText(new Uint8Array())).toBe("");
  });

  it("reads the UTF-16 a Windows shell writes, by its byte order mark", () => {
    expect(decodeText(Buffer.from(`﻿${JSON_TEXT}`, "utf16le"))).toBe(JSON_TEXT);
  });

  it("reads another encoding when the text was declared in it", () => {
    expect(decodeText(CP1251, "windows-1251")).toBe("Привет");
    // The first declaration it can use: one naming UTF-8 was already wrong.
    expect(decodeText(CP1251, " UTF-8 ", null, "windows-1251")).toBe("Привет");
  });

  it("takes valid UTF-8 as UTF-8 whatever it was declared as", () => {
    expect(decodeText(Buffer.from("Привет"), "windows-1251")).toBe("Привет");
  });

  it("falls back to UTF-8 on a declaration it does not know", () => {
    expect(decodeText(CP1251, "x-not-an-encoding")).toBe("�".repeat(6));
    expect(decodeText(CP1251)).toBe("�".repeat(6));
  });
});
