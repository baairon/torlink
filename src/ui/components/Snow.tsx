import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Box, useStdout, type DOMElement } from "ink";
import { SNOW_TICK_MS, drawSnow, newSnow, stepSnow } from "../snow";

const GAP = 2; // clear cells kept either side of the children, and a row above and below

// Snow around the children, on a frame cols x rows that starts at the top of
// the screen. It is painted straight to the terminal and never passes through
// Ink, which rebuilds and rewrites the whole screen for every frame: a tick
// here writes only the cells that changed. Each cell is addressed by its place
// on the screen and the cursor put back after, because where Ink rests the
// cursor depends on the frame it drew before; and Ink wipes whole lines when
// it redraws, so the snow goes back on after every write of its.
export function Snowfall({ cols, rows, children }: { cols: number; rows: number; children: ReactNode }) {
  const { stdout } = useStdout();
  const content = useRef<DOMElement>(null);

  // A layout effect, so the snow has stopped before Ink draws what replaces
  // the splash.
  useLayoutEffect(() => {
    const snow = newSnow(cols, rows);
    const write = stdout.write;
    let shown = new Map<number, string>();
    // A tick paints the cells that changed, a write of Ink's all of them.
    const paint = (cells: Map<number, string>, all: boolean): void => {
      const node = content.current;
      const box = node?.yogaNode?.getComputedLayout();
      // Mid-resize the frame is stale, and so is where it sits.
      if (!node || !box || stdout.columns !== cols || stdout.rows !== rows + 1) return;
      // Once a short window has squeezed the box, Yoga can go on reporting it
      // a row smaller than what its children fill, so they are asked as well.
      const reach = (side: "top" | "left", size: "height" | "width"): number =>
        Math.max(
          box[size],
          ...node.childNodes.map((kid) => {
            const at = kid.yogaNode?.getComputedLayout();
            return at ? at[side] + at[size] : 0;
          }),
        );
      const bottom = box.top + reach("top", "height");
      const right = box.left + reach("left", "width");
      let out = "";
      const put = (at: number, text: string): void => {
        const x = at % cols;
        const y = Math.floor(at / cols);
        const behind = y >= box.top - 1 && y <= bottom && x >= box.left - GAP && x < right + GAP;
        if (!behind) out += `\x1b[${y + 1};${x + 1}H${text}`;
      };
      for (const at of shown.keys()) if (!cells.has(at)) put(at, " ");
      for (const [at, text] of cells) if (all || shown.get(at) !== text) put(at, text);
      shown = cells;
      if (out) write.call(stdout, `\x1b7${out}\x1b8`);
    };
    stdout.write = ((...args: Parameters<typeof write>) => {
      const sent = write.apply(stdout, args);
      paint(shown, true);
      return sent;
    }) as typeof write;
    const timer = setInterval(() => {
      stepSnow(snow);
      paint(drawSnow(snow), false);
    }, SNOW_TICK_MS);
    timer.unref?.();
    return () => {
      clearInterval(timer);
      stdout.write = write;
    };
  }, [cols, rows, stdout]);

  return (
    <Box ref={content} flexDirection="column" alignItems="center">
      {children}
    </Box>
  );
}
