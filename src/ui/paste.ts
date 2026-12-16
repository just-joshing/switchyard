// A long paste sits beside the message box as a card instead of filling it, with a marker where it
// was pasted. Sending puts the full text back at its marker, so the agent gets what was pasted.
export interface Paste { n: number; text: string; marker: string }

const LONG_LINES = 15;
const LONG_CHARS = 2000;

export const lineCount = (text: string) => text.split("\n").length;
export const isLong = (text: string) => lineCount(text) >= LONG_LINES || text.length >= LONG_CHARS;

export function newPaste(text: string, existing: Paste[]): Paste {
  const n = Math.max(0, ...existing.map((p) => p.n)) + 1;
  const lines = lineCount(text);
  return { n, text, marker: `[paste #${n}, ${lines > 1 ? `${lines} lines` : `${text.length} characters`}]` };
}

// The card's first two lines, unindented, so nested code doesn't sit shifted right under its parent.
export const preview = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2).join("\n");

// A card that's still showing gets sent even if its marker was edited away: the cards are what
// you see going out, so a half-deleted marker can't silently drop a paste.
export function expand(text: string, pastes: Paste[]): string {
  let out = text;
  const loose: string[] = [];
  for (const p of pastes) {
    const at = out.indexOf(p.marker);
    if (at < 0) loose.push(p.text);
    else out = out.slice(0, at) + p.text + out.slice(at + p.marker.length);
  }
  return [out, ...loose].filter((s) => s.trim()).join("\n\n");
}
