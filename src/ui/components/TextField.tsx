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
// True when index i falls between the two halves of a surrogate pair.
const insidePair = (value: string, i: number): boolean =>
  isLow(value.charCodeAt(i)) && isHigh(value.charCodeAt(i - 1));

// One code point left (or right) of the cursor. Arrow keys and backspace work
// on what the user sees, and half of a surrogate pair is not a character: it
// renders as a replacement glyph and leaves a lone surrogate no later edit can
// repair. A cursor that somehow sits inside a pair moves to that pair's edge.
export function stepLeft(value: string, cursor: number): number {
  const at = clamp(value, cursor);
  if (at === 0) return 0;
  if (insidePair(value, at)) return at - 1;
  if (isLow(value.charCodeAt(at - 1)) && at >= 2 && isHigh(value.charCodeAt(at - 2))) return at - 2;
  return at - 1;
}

export function stepRight(value: string, cursor: number): number {
  const at = clamp(value, cursor);
  if (at >= value.length) return value.length;
  if (insidePair(value, at)) return at + 1;
  if (isHigh(value.charCodeAt(at)) && isLow(value.charCodeAt(at + 1))) return at + 2;
  return at + 1;
}

export function deleteBefore(value: string, cursor: number): Edit {
  const at = clamp(value, cursor);
  if (at === 0) return { value, cursor: at };
  const start = stepLeft(value, at);
  // A cursor inside a pair deletes the whole code point it sits in.
  const end = insidePair(value, at) ? at + 1 : at;
  return { value: value.slice(0, start) + value.slice(end), cursor: start };
}

export function deleteAt(value: string, cursor: number): Edit {
  const at = clamp(value, cursor);
  if (at === value.length) return { value, cursor: at };
  const end = stepRight(value, at);
  const start = insidePair(value, at) ? at - 1 : at;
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

interface View {
  before: string;
  at: string;
  after: string;
}

// The three runs the field draws: the text left of the cursor, the character
// under it, and the text to its right, windowed so the cursor stays visible in
// `width` columns with one character of context after it. Every cut sits on a
// code point boundary, because half of a surrogate pair draws as a replacement
// glyph: the character under the cursor is taken whole, and a window edge that
// lands inside a pair gives that character up, so the window only gets
// narrower, never wider.
export function viewOf(value: string, cursor: number, width?: number): View {
  const clamped = clamp(value, cursor);
  const at = insidePair(value, clamped) ? clamped - 1 : clamped;
  const viewW = width && width > 0 ? width : Infinity;
  let start = value.length + 1 > viewW && at >= viewW - 1 ? at - viewW + 2 : 0;
  let end = Math.min(value.length, start + viewW);
  if (insidePair(value, start)) start++;
  if (insidePair(value, end)) end--;
  const atEnd = stepRight(value, at);
  return {
    before: value.slice(start, at),
    at: at < value.length ? value.slice(at, atEnd) : CURSOR,
    after: value.slice(atEnd, Math.max(atEnd, end)),
  };
}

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

  const view = viewOf(value, cursor, width);
  return (
    <Text>
      {view.before}
      <Text inverse>{view.at}</Text>
      {view.after}
    </Text>
  );
}
