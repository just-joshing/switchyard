// What a reload would lose. Switchyard reloads itself for a UI update only while you're away from the
// window and none of this is true, so you come back to the new version with nothing missing.

// Things that live only on screen: a thread scrolled away from its end, a picture not saved yet.
// Each says, in words, why it holds off a reload.
const held = new Map<unknown, string>();
export const hold = (what: unknown, on = true, why = "something on screen isn't saved yet") => { if (on) held.set(what, why); else held.delete(what); };

// A message or answer on its way to the broker isn't anywhere a reload could bring it back from.
let sending = 0;
export const sendingWhile = <T>(p: Promise<T>): Promise<T> => {
  sending++;
  return p.finally(() => sending--);
};

const TYPED = new Set(["text", "search", "url", "email", "number", "password", ""]);

// Message boxes and question answers keep their own text, so only typing anywhere else counts,
// canvases included. The status popup is a dialog too, but closing it loses nothing.
const typedOrOpen = (doc: Document): string | undefined => {
  if (doc.querySelector('[role="dialog"]:not(.status-pop), dialog[open]')) return "a dialog is open";
  for (const el of doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
    if (el.closest(".composer, form.new, .ask") || (el instanceof HTMLInputElement && !TYPED.has(el.type))) continue;
    if (el.value.trim() && el.value !== el.defaultValue) return doc === document ? "you've typed in a field outside the message box" : "you've typed in a canvas";
  }
  for (const frame of doc.querySelectorAll("iframe")) {
    try {
      const why = frame.contentDocument && typedOrOpen(frame.contentDocument);
      if (why) return why;
    } catch {}
  }
  return undefined;
};

/** Why a reload now would lose something, or undefined if it wouldn't. */
const holdReason = (): string | undefined =>
  held.values().next().value ?? (sending > 0 ? "a message is still on its way" : typedOrOpen(document));
export const wouldLose = (): boolean => !!holdReason();
