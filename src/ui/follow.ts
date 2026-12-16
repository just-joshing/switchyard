// Whether a transcript keeps following new output after it scrolls. You follow while you're at the
// bottom; scrolling up yourself stops it, and coming back down to the bottom starts it again. The
// view moving up for any other reason, like the browser pulling scrollTop in when a card goes and
// the thread gets shorter, isn't you, so it never stops following on its own.
// `gap` is how many pixels of transcript sit below the visible part, and `yours` whether you were
// scrolling (wheel, touch, keys or a held pointer) when it moved.
export function followAfterScroll(following: boolean, top: number, lastTop: number, gap: number, yours: boolean): boolean {
  if (gap < 2) return true;
  if (top < lastTop && yours) return false;
  return following || gap < 40;
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Whether a key scrolls the transcript rather than typing or acting in something inside it. */
export function scrollKey(key: string, target: { closest?: (s: string) => unknown } | null): boolean {
  return SCROLL_KEYS.has(key) && !target?.closest?.("input, textarea, select, [contenteditable]");
}
