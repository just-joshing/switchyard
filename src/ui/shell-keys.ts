// What the Shell panel's on-screen keys send, for a phone keyboard that has no Esc, Tab, Ctrl or
// arrows. Kept apart from the panel so it can be tested.

/** A key as the terminal expects it: arrows depend on whether a program like vim or top turned on application cursor mode. */
export function keySequence(key: string, applicationCursor: boolean): string {
  const arrow = { up: "A", down: "B", right: "C", left: "D" }[key];
  if (arrow) return `\x1b${applicationCursor ? "O" : "["}${arrow}`;
  return { esc: "\x1b", tab: "\t", "ctrl-c": "\x03", "ctrl-d": "\x04" }[key] ?? key;
}

/**
 * What a typed character becomes with the on-screen Ctrl held: Ctrl-A to Ctrl-Z, and the few
 * punctuation keys that have a control code. Anything else, or more than one character (a
 * paste, an autocorrected word), goes through unchanged.
 */
export function withCtrl(d: string): string {
  if (d.length !== 1) return d;
  const c = d.toUpperCase().charCodeAt(0);
  if (c >= 64 && c <= 95) return String.fromCharCode(c - 64);
  if (d === " " || d === "2") return "\x00";
  if (d === "/" || d === "?") return "\x1f";
  return d;
}
