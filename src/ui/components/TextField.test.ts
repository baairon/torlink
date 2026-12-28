import { createElement } from "react";
import { describe, it, expect, vi } from "vitest";
import { KEY, renderUI } from "../testHarness";
import {
  TextField,
  deleteAt,
  deleteBefore,
  deleteWordAfter,
  stepLeft,
  stepRight,
  viewOf,
  wordLeft,
  wordRight,
} from "./TextField";

describe("wordLeft", () => {
  it("jumps to the start of the previous word, crossing runs of spaces", () => {
    expect(wordLeft("one two", 7)).toBe(4);
    expect(wordLeft("one two", 4)).toBe(0);
    expect(wordLeft("one   two", 6)).toBe(0);
    expect(wordLeft("one two", 5)).toBe(4);
  });

  it("stays put at the start of the line", () => {
    expect(wordLeft("one", 0)).toBe(0);
    expect(wordLeft("", 0)).toBe(0);
  });
});

describe("wordRight", () => {
  it("jumps past the end of the next word, crossing runs of spaces", () => {
    expect(wordRight("one two", 0)).toBe(3);
    expect(wordRight("one two", 3)).toBe(7);
    expect(wordRight("one   two", 3)).toBe(9);
    expect(wordRight("one two", 5)).toBe(7);
  });

  it("stays put at the end of the line", () => {
    expect(wordRight("one", 3)).toBe(3);
    expect(wordRight("", 0)).toBe(0);
  });
});

describe("deleteWordAfter", () => {
  it("removes through the end of the next word, keeping the cursor in place", () => {
    expect(deleteWordAfter("one two", 3)).toEqual({ value: "one", cursor: 3 });
    expect(deleteWordAfter("one two three", 4)).toEqual({ value: "one  three", cursor: 4 });
    expect(deleteWordAfter("one   two", 3)).toEqual({ value: "one", cursor: 3 });
  });

  it("no-ops at the end of the line", () => {
    expect(deleteWordAfter("one", 3)).toEqual({ value: "one", cursor: 3 });
    expect(deleteWordAfter("", 0)).toEqual({ value: "", cursor: 0 });
  });
});

describe("deleteAt", () => {
  it("removes the character under the cursor without moving it", () => {
    expect(deleteAt("abc", 0)).toEqual({ value: "bc", cursor: 0 });
    expect(deleteAt("abc", 1)).toEqual({ value: "ac", cursor: 1 });
  });

  it("no-ops at the end of the line", () => {
    expect(deleteAt("abc", 3)).toEqual({ value: "abc", cursor: 3 });
    expect(deleteAt("", 0)).toEqual({ value: "", cursor: 0 });
  });
});

// A string is well-formed when every surrogate is half of a pair.
function wellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false;
    }
  }
  return true;
}

describe("code point steps", () => {
  it("moves over an emoji as one character", () => {
    expect(stepLeft("🎬abc", 2)).toBe(0);
    expect(stepLeft("a🎬", 3)).toBe(1);
    expect(stepRight("🎬abc", 0)).toBe(2);
    expect(stepRight("a🎬b", 1)).toBe(3);
  });

  it("keeps plain characters one at a time", () => {
    expect(stepLeft("abc", 2)).toBe(1);
    expect(stepRight("abc", 1)).toBe(2);
    expect(stepLeft("abc", 0)).toBe(0);
    expect(stepRight("abc", 3)).toBe(3);
  });
});

describe("deleteBefore", () => {
  it("removes a whole emoji, not half a surrogate pair", () => {
    expect(deleteBefore("🎬abc", 2)).toEqual({ value: "abc", cursor: 0 });
    expect(deleteBefore("a🎬", 3)).toEqual({ value: "a", cursor: 1 });
  });

  it("no-ops at the start of the line", () => {
    expect(deleteBefore("abc", 0)).toEqual({ value: "abc", cursor: 0 });
  });
});

describe("surrogate safety", () => {
  it("never leaves a lone surrogate at any cursor", () => {
    for (const value of ["🎬abc", "a🎬b", "🎬🎬", "日本🎬", "ok"]) {
      for (let cursor = 0; cursor <= value.length; cursor++) {
        expect(wellFormed(deleteBefore(value, cursor).value)).toBe(true);
        expect(wellFormed(deleteAt(value, cursor).value)).toBe(true);
      }
    }
  });
});

describe("viewOf", () => {
  it("draws an emoji under the cursor whole", () => {
    expect(viewOf("🎬abc", 0)).toEqual({ before: "", at: "🎬", after: "abc" });
    expect(viewOf("a🎬b", 1)).toEqual({ before: "a", at: "🎬", after: "b" });
  });

  it("draws plain text one character under the cursor, and a blank cell at the end", () => {
    expect(viewOf("abc", 1)).toEqual({ before: "a", at: "b", after: "c" });
    expect(viewOf("abc", 3)).toEqual({ before: "abc", at: " ", after: "" });
  });

  it("follows the cursor in a narrow window, one character of context after it", () => {
    expect(viewOf("abcdefgh", 1, 4)).toEqual({ before: "a", at: "b", after: "cd" });
    expect(viewOf("abcdefgh", 6, 4)).toEqual({ before: "ef", at: "g", after: "h" });
    expect(viewOf("abcdefgh", 8, 4)).toEqual({ before: "gh", at: " ", after: "" });
  });

  it("gives up an emoji a window edge would split", () => {
    expect(viewOf("ab🎬cd", 5, 4)).toEqual({ before: "c", at: "d", after: "" });
    expect(viewOf("abc🎬", 0, 4)).toEqual({ before: "", at: "a", after: "bc" });
  });

  it("never draws a lone surrogate, and never more than the width", () => {
    for (const value of ["🎬abc", "a🎬b", "🎬🎬", "日本🎬", "ab🎬cd🎬", "ok"]) {
      for (const width of [undefined, 2, 3, 4, 5]) {
        for (let cursor = 0; cursor <= value.length; cursor++) {
          const { before, at, after } = viewOf(value, cursor, width);
          expect(wellFormed(before) && wellFormed(at) && wellFormed(after)).toBe(true);
          if (width !== undefined) expect((before + at + after).length).toBeLessThanOrEqual(width);
        }
      }
    }
  });
});

describe("TextField", () => {
  it("keeps an emoji whole when the cursor moves onto it", async () => {
    const ui = renderUI(createElement(TextField, { defaultValue: "a🎬" }));
    try {
      await vi.waitFor(() => expect(ui.frame()).toContain("a🎬"));
      ui.press(`${KEY.esc}[D`); // left arrow
      await vi.waitFor(() => expect(ui.rawFrame()).toContain(`${KEY.esc}[7m🎬`));
      expect(wellFormed(ui.rawFrame())).toBe(true);
      expect(ui.frame().trim()).toBe("a🎬");
    } finally {
      ui.unmount();
    }
  });
});
