// Every keyboard shortcut in one table: the window's key handler matches against it and the ?
// overlay lists it, so a new shortcut only needs a row here and a case where it's handled.
//
// Chords use ⌘ or ⌘⇧, never ⌥: AeroSpace takes Option with almost every key. Edge app windows let
// the page take these; a normal Edge tab keeps ⌘N and ⌘⇧N for itself. Keys that only act on the
// focused control, like ⌥↑ on an icon bar button, are listed here but handled by that control.

export type ShortcutId =
  | "need" | "unread" | "last-session" | "prev-session" | "next-session" | "prev-effort" | "next-effort" | "effort"
  | "finder" | "new-session" | "new-effort" | "composer" | "stop" | "rail" | "help" | "reload" | "shell";

type Chord = { meta?: boolean; shift?: boolean; key?: string; code?: string };

export type Shortcut = {
  id?: ShortcutId;
  group: string;
  /** How the keys read, like "⌘J". */
  keys: string;
  does: string;
  /** For aria-keyshortcuts on the control that does the same thing. */
  aria?: string;
  chords?: Chord[];
};

const digits = Array.from({ length: 9 }, (_, i) => ({ meta: true, code: `Digit${i + 1}` }));

export const SHORTCUTS: Shortcut[] = [
  { id: "need", group: "Go to", keys: "⌘J", aria: "Meta+J", does: "Next session that needs you or failed", chords: [{ meta: true, key: "j" }] },
  { id: "unread", group: "Go to", keys: "⌘U", aria: "Meta+U", does: "Next new session: finished and unread, or a background result waiting", chords: [{ meta: true, key: "u" }] },
  { id: "last-session", group: "Go to", keys: "⌘'", aria: "Meta+Quote", does: "Swap back to the last session", chords: [{ meta: true, code: "Quote" }] },
  { id: "next-session", group: "Go to", keys: "⌘]", aria: "Meta+BracketRight", does: "Next session down the sidebar", chords: [{ meta: true, code: "BracketRight" }] },
  { id: "prev-session", group: "Go to", keys: "⌘[", aria: "Meta+BracketLeft", does: "Previous session up the sidebar", chords: [{ meta: true, code: "BracketLeft" }] },
  { id: "next-effort", group: "Go to", keys: "⌘⇧]", aria: "Meta+Shift+BracketRight", does: "Next effort in the sidebar", chords: [{ meta: true, shift: true, code: "BracketRight" }] },
  { id: "prev-effort", group: "Go to", keys: "⌘⇧[", aria: "Meta+Shift+BracketLeft", does: "Previous effort in the sidebar", chords: [{ meta: true, shift: true, code: "BracketLeft" }] },
  { id: "effort", group: "Go to", keys: "⌘1 – ⌘9", does: "First to ninth effort in the sidebar", chords: digits },
  { id: "finder", group: "Go to", keys: "⌘K", aria: "Meta+K", does: "Find any effort or session, closed ones too", chords: [{ meta: true, key: "k" }] },
  { id: "new-session", group: "Start", keys: "⌘N", aria: "Meta+N", does: "New session: it files itself under the goal or area it belongs to", chords: [{ meta: true, key: "n" }] },
  { id: "new-effort", group: "Start", keys: "⌘⇧N", aria: "Meta+Shift+N", does: "New effort", chords: [{ meta: true, shift: true, key: "n" }] },
  { id: "composer", group: "Session", keys: "⌘I", aria: "Meta+I", does: "Put the cursor in the message box", chords: [{ meta: true, key: "i" }] },
  { id: "stop", group: "Session", keys: "⌘.", aria: "Meta+Period", does: "Stop the agent while it works", chords: [{ meta: true, code: "Period" }] },
  { id: "rail", group: "Window", keys: "⌘\\", aria: "Meta+Backslash", does: "Fold or unfold the list beside the icon bar", chords: [{ meta: true, code: "Backslash" }] },
  { id: "help", group: "Window", keys: "⌘/ or ?", aria: "Meta+Slash Shift+Slash", does: "Show these shortcuts", chords: [{ meta: true, code: "Slash" }, { key: "?", shift: true }] },
  { id: "shell", group: "Window", keys: "⌘⇧E", aria: "Meta+Shift+E", does: "Open or close the Shell panel", chords: [{ meta: true, shift: true, key: "e" }] },
  { id: "reload", group: "Window", keys: "⌘R", aria: "Meta+R", does: "Reload, keeping unsent text and pictures", chords: [{ meta: true, key: "r" }] },
  { group: "Window", keys: "Esc", does: "Close the finder, this list or a dialog" },
  { group: "Icon bar", keys: "⌥↑ ⌥↓", does: "Move the focused button up or down; or drag it (hold it first on a touchscreen). Settings resets the order" },
  { group: "Message box", keys: "↵", does: "Send, or steer the agent at its next step while it works" },
  { group: "Message box", keys: "⇧↵", does: "New line" },
  { group: "Message box", keys: "⌃↵ or ⌥↵", does: "Queue it for after the current run" },
  { group: "Message box", keys: "Esc Esc or ⌃C", does: "Stop the agent" },
  { group: "Message box", keys: "↑ ↓ Tab", does: "Pick a slash command after typing /" },
  { group: "Question", keys: "1 – 9", does: "Pick that choice" },
  { group: "Question", keys: "Esc", does: "Ask me later" },
  { group: "Timeline", keys: "← → Home End", does: "Move between turns" },
];

export const shortcut = (id: ShortcutId): Shortcut => SHORTCUTS.find((s) => s.id === id)!;

/** A control's tooltip with its shortcut, like "Find a session (⌘K)". */
export const withKeys = (title: string, id: ShortcutId): string => `${title} (${shortcut(id).keys})`;

type KeyLike = { key: string; code: string; metaKey: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean };

/**
 * The shortcut a keypress triggers, if any. Modifiers must match exactly, so ⌘⇧N isn't taken
 * for ⌘N. A bare key like ? is left alone while `typing` (the focus takes text).
 */
export function shortcutFor(e: KeyLike, typing: boolean): ShortcutId | undefined {
  if (e.altKey || e.ctrlKey) return undefined;
  for (const s of SHORTCUTS) {
    for (const c of s.chords ?? []) {
      if (!!c.meta !== e.metaKey || !!c.shift !== e.shiftKey) continue;
      if (c.code ? c.code !== e.code : c.key !== e.key.toLowerCase() && c.key !== e.key) continue;
      if (!c.meta && typing) continue;
      return s.id;
    }
  }
  return undefined;
}

/** The sessions a window showed last and the one before, after it shows `id`. */
export function sawSession(seen: { now?: string; before?: string }, id: string | undefined): { now?: string; before?: string } {
  if (!id || id === seen.now) return seen;
  return { now: id, before: seen.now ?? seen.before };
}

/** Which effort ⌘1 to ⌘9 opens: 0 for ⌘1. */
export const effortIndex = (code: string): number => Number(code.replace("Digit", "")) - 1;

/** Where a step from position `at` of `n` lands, wrapping round. -1 for `at` starts from the edge. */
export const stepIn = (n: number, at: number, by: 1 | -1): number => (at < 0 ? (by > 0 ? 0 : n - 1) : (at + by + n) % n);
