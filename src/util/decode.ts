// Text out of bytes that came from outside torlink: a file written by hand, a
// feed. UTF-8 whenever the bytes are valid UTF-8, which text in another
// encoding does not pass for by accident. Otherwise UTF-16 by its byte order
// mark (what Windows PowerShell writes), else the first encoding the text was
// declared in that this runtime knows, else UTF-8 with the bad bytes replaced.
// A leading byte order mark is dropped: no editor shows one, and JSON.parse
// refuses it.
export function decodeText(bytes: Uint8Array, ...declared: (string | null | undefined)[]): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {}
  const marked = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : null;
  for (const label of [marked, ...declared]) {
    const name = label?.trim();
    if (!name || /^utf-?8$/i.test(name)) continue;
    try {
      return new TextDecoder(name).decode(bytes);
    } catch {}
  }
  return new TextDecoder().decode(bytes);
}
