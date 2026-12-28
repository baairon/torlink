import { useState } from "react";
import { Text, useInput } from "ink";

export interface TextFieldProps {
  isDisabled?: boolean;
  defaultValue?: string;
  placeholder?: string;
  width?: number;
  onChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
  onExitDown?: () => void;
  onExitLeft?: () => void;
}

interface Edit {
  value: string;
  cursor: number;
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const clamp = (value: string, cursor: number): number =>
  Math.max(0, Math.min(value.length, cursor));

// One code point left (or right) of the cursor. Arrow keys and backspace work
// on what the user sees, and half of a surrogate pair is not a character: it
// renders as a replacement glyph and leaves a lone surrogate no later edit can
// repair. A cursor that somehow sits inside a pair moves to that pair's edge.
export function stepLeft(value: string, cursor: number): number {
  const at = clamp(value, cursor);
  if (at === 0) return 0;
  if (isLow(value.charCodeAt(at)) && isHigh(value.charCodeAt(at - 1))) return at - 1;
  if (isLow(value.charCodeAt(at - 1)) && at >= 2 && isHigh(value.charCodeAt(at - 2))) return at - 2;
  return at - 1;
}

export function stepRight(value: string, cursor: number): number {
  const at = clamp(value, cursor);
  if (at >= value.length) return value.length;
  if (isLow(value.charCodeAt(at)) && isHigh(value.charCodeAt(at - 1))) return at + 1;
  if (isHigh(value.charCodeAt(at)) && isLow(value.charCodeAt(at + 1))) return at + 2;
  return at + 1;
}

export function deleteBefore(value: string, cursor: number): Edit {
  const at = clamp(value, cursor);
  if (at === 0) return { value, cursor: at };
  const start = stepLeft(value, at);
  // A cursor inside a pair deletes the whole code point it sits in.
  const end = isLow(value.charCodeAt(at)) && isHigh(value.charCodeAt(at - 1)) ? at + 1 : at;
  return { value: value.slice(0, start) + value.slice(end), cursor: start };
}

export function deleteAt(value: string, cursor: number): Edit {
  const at = clamp(value, cursor);
  if (at === value.length) return { value, cursor: at };
  const end = stepRight(value, at);
  const start = isLow(value.charCodeAt(at)) && isHigh(value.charCodeAt(at - 1)) ? at - 1 : at;
  return { value: value.slice(0, start) + value.slice(end), cursor: start };
}

export function deleteWordBefore(value: string, cursor: number): Edit {
  let i = cursor;
  while (i > 0 && value[i - 1] === " ") i--;
  while (i > 0 && value[i - 1] !== " ") i--;
  return { value: value.slice(0, i) + value.slice(cursor), cursor: i };
}

export function wordLeft(value: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && value[i - 1] === " ") i--;
  while (i > 0 && value[i - 1] !== " ") i--;
  return i;
}

export function wordRight(value: string, cursor: number): number {
  let i = cursor;
  while (i < value.length && value[i] === " ") i++;
  while (i < value.length && value[i] !== " ") i++;
  return i;
}

export function deleteWordAfter(value: string, cursor: number): Edit {
  return { value: value.slice(0, cursor) + value.slice(wordRight(value, cursor)), cursor };
}

export function killToEnd(value: string, cursor: number): Edit {
  return { value: value.slice(0, cursor), cursor };
}

export function insertAt(value: string, cursor: number, text: string): Edit {
  return {
    value: value.slice(0, cursor) + text + value.slice(cursor),
    cursor: cursor + text.length,
  };
}

const CURSOR = " ";

export function TextField({
  isDisabled = false,
  defaultValue = "",
  placeholder = "",
  width,
  onChange,
  onSubmit,
  onExitDown,
  onExitLeft,
}: TextFieldProps) {
  const [value, setValue] = useState(defaultValue);
  const [cursor, setCursor] = useState(defaultValue.length);

  function apply(next: Edit): void {
    setValue(next.value);
    setCursor(Math.max(0, Math.min(next.value.length, next.cursor)));
    if (next.value !== value) onChange?.(next.value);
  }

  useInput(
    (input, key) => {
      if (key.downArrow || key.tab) {
        onExitDown?.();
        return;
      }
      if (key.upArrow || (key.ctrl && input === "c")) return;

      if (key.return) {
        onSubmit?.(value);
        return;
      }

      if (key.home) {
        setCursor(0);
        return;
      }
      if (key.end) {
        setCursor(value.length);
        return;
      }

      // Modifier+named-key combos must be handled before the ctrl switch:
      // named keys arrive with an empty input, so they'd hit its default arm
      // and vanish.
      if (key.leftArrow) {
        if (key.ctrl || key.meta) {
          setCursor(wordLeft(value, cursor));
          return;
        }
        if (cursor === 0) {
          onExitLeft?.();
          return;
        }
        setCursor(stepLeft(value, cursor));
        return;
      }
      if (key.rightArrow) {
        if (key.ctrl || key.meta) {
          setCursor(wordRight(value, cursor));
          return;
        }
        setCursor(stepRight(value, cursor));
        return;
      }
      if (key.delete) {
        apply(key.ctrl || key.meta ? deleteWordAfter(value, cursor) : deleteAt(value, cursor));
        return;
      }
      if (key.backspace) {
        apply(key.ctrl || key.meta ? deleteWordBefore(value, cursor) : deleteBefore(value, cursor));
        return;
      }

      if (key.ctrl) {
        switch (input) {
          case "u":
            apply({ value: "", cursor: 0 });
            return;
          case "w":
            apply(deleteWordBefore(value, cursor));
            return;
          case "k":
            apply(killToEnd(value, cursor));
            return;
          case "a":
            setCursor(0);
            return;
          case "e":
            setCursor(value.length);
            return;
          // Every other ctrl combo is swallowed so views behind the field
          // never see it; ctrl+d stays free for view-level bindings.
          default:
            return;
        }
      }

      if (key.meta) {
        if (input === "d") {
          apply(deleteWordAfter(value, cursor));
        }
        return;
      }
      if (!input) return;
      const text = input
        .replace(/\x1b?\[<\d+;\d+;\d+[Mm]/g, "") // SGR mouse
        .replace(/\x1b\[20[01]~/g, "") // Bracketed paste
        .replace(/[\r\n]+/g, ""); // Newlines
      if (!text) return;
      apply(insertAt(value, cursor, text));
    },
    { isActive: !isDisabled },
  );

  if (isDisabled) {
    return value ? <Text>{value}</Text> : <Text dimColor>{placeholder}</Text>;
  }

  if (value.length === 0) {
    if (placeholder) {
      return (
        <Text>
          <Text inverse>{placeholder[0]}</Text>
          <Text dimColor>{placeholder.slice(1)}</Text>
        </Text>
      );
    }
    return <Text inverse>{CURSOR}</Text>;
  }

  // Compute a viewport window that keeps the cursor visible.
  // The cursor char itself always occupies 1 column inside the viewport.
  const viewW = width && width > 0 ? width : Infinity;
  let viewStart = 0;
  if (value.length + 1 > viewW) {
    // Ensure cursor position is visible: keep at least 1 char of context
    // after the cursor when possible.
    const cursorScreenPos = cursor; // 0-indexed position in full string
    if (cursorScreenPos >= viewW - 1) {
      viewStart = cursorScreenPos - viewW + 2;
    }
  }
  const viewEnd = viewStart + viewW;

  const before = value.slice(Math.max(viewStart, 0), cursor);
  const atChar = value[cursor] ?? CURSOR;
  const after =
    cursor < value.length ? value.slice(cursor + 1, Math.min(value.length, viewEnd)) : "";
  return (
    <Text>
      {before}
      <Text inverse>{atChar}</Text>
      {after}
    </Text>
  );
}
