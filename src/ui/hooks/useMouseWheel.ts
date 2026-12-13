import { useEffect } from "react";
import { useStdin, useStdout } from "ink";

// The terminal reports the mouse as SGR sequences: ESC [ < button ; col ; row,
// then M (press) or m (release). Wheel up is button 64 and down is 65, plus 4,
// 8 or 16 while shift, alt or ctrl is held; 66 and 67 are a sideways scroll.
const MOUSE_REPORT = /\x1b\[<(\d+);\d+;\d+[Mm]/g;

// A report cut off at the end of a read. Only one that has got as far as
// "ESC [ <" is held back: a lone ESC is the escape key and must go through.
const CUT_OFF = /\x1b\[<[\d;]*$/;

const ARROW_UP = "\x1b[A";
const ARROW_DOWN = "\x1b[B";

/**
 * Turn the wheel into arrow keys and drop every other mouse report. Mouse
 * reporting is only on for the wheel, so a click or a drag means nothing to
 * the app, and left in it would reach every key handler as stray text.
 */
export function translateMouse(text: string): string {
  return text.replace(MOUSE_REPORT, (_, raw: string) => {
    const code = Number(raw);
    if ((code & 0b1100_0000) !== 64) return "";
    const button = code & 0b11;
    return button === 0 ? ARROW_UP : button === 1 ? ARROW_DOWN : "";
  });
}

export function useMouseWheel(): void {
  const { stdin } = useStdin();
  const { stdout } = useStdout();

  useEffect(() => {
    stdout.write("\x1b[?1000h\x1b[?1006h");

    // Ink 7 takes input by calling stdin.read() on 'readable', so this is the
    // one place to see it before Ink parses it into keys. (Re-emitting arrows
    // as 'data' events, as this hook used to, reaches nothing: Ink no longer
    // listens for them.)
    const read = stdin.read;
    let held = "";
    stdin.read = function (this: NodeJS.ReadStream, size?: number) {
      const chunk: unknown = read.call(this, size);
      if (chunk === null) return chunk;
      let text = held + (typeof chunk === "string" ? chunk : String(chunk));
      held = "";
      const cut = CUT_OFF.exec(text);
      if (cut) {
        held = cut[0];
        text = text.slice(0, cut.index);
      }
      return translateMouse(text);
    } as typeof stdin.read;

    return () => {
      stdout.write("\x1b[?1000l\x1b[?1006l");
      stdin.read = read;
    };
  }, [stdin, stdout]);
}
