import { stripVTControlCharacters } from "node:util";
import { stripControl } from "../util/format";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};
const MAX_TEXT = 16_000;

// Plain terminal text only. Preserve paragraphs without letting HTML, ANSI,
// or encoded control characters affect the surrounding terminal.
export function plainDescription(value: unknown): string {
  if (typeof value !== "string") return "";
  let text = value.slice(0, 128_000).replace(/<!\[CDATA\[|\]\]>/g, "");
  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
      if (!entity.startsWith("#")) return ENTITIES[entity.toLowerCase()] ?? whole;
      const hex = entity[1]?.toLowerCase() === "x";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
  }
  text = stripVTControlCharacters(text)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<\s*(?:br\b[^>]*|\/(?:p|div|li|h[1-6]|tr))\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n").map((line) => stripControl(line.replace(/\t/g, " ")).replace(/ +/g, " ").trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n").trim();
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + "\n[Description truncated]" : text;
}

export function descriptionField(item: string, name: string): string {
  return item.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"))?.[1] ?? "";
}
