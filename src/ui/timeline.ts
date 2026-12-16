// The conversation timeline: a tick on the transcript's edge for each message you sent or question
// you answered, for threads long enough to need it.
export const MIN_PROMPTS = 6;

type Row = { id: string; kind: string; text?: string; superseded?: boolean; scheduled?: number };

/** Your messages and answers, oldest first (not scheduled prompts, which you didn't type), each with a one-line preview; none for a short thread. */
export function prompts(items: Row[]): { id: string; preview: string }[] {
  const mine = items.filter((i) => (i.kind === "user" && !i.scheduled || i.kind === "answer") && !i.superseded);
  if (mine.length < MIN_PROMPTS) return [];
  return mine.map((i) => ({ id: i.id, preview: `${i.kind === "answer" ? "Answered: " : ""}${previewLine(i.text ?? "")}` }));
}

/** The first line with words in it, without markdown marks, cut to `max` characters. */
export function previewLine(text: string, max = 120): string {
  const line = text.split("\n").map((l) => l.replace(/^\s*(#+|>|[-*+]|\d+\.)\s+/, "").replace(/[*_`]+/g, "").trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || "(image)";
}

/** A peer message's sender: their name cut to one line of about 60 characters, and the short id. */
export function peerFrom(id: string | undefined, name: string | undefined): { name: string; short: string } {
  const short = id?.slice(0, 8) ?? "?";
  return { name: name?.trim() ? previewLine(name, 60) : "session", short };
}

/** Whether marks at these fractions of a rail `railPx` tall would sit closer than `gapPx`, so dots would touch. */
export function crowded(tops: number[], railPx: number, gapPx = 10): boolean {
  const sorted = [...tops].sort((a, b) => a - b);
  return sorted.some((t, i) => i > 0 && (t - sorted[i - 1]) * railPx < gapPx);
}

/** The part of the thread on screen, as fractions of its height; none when all of it fits. */
export function onScreen(viewTop: number, viewHeight: number, threadHeight: number): { top: number; height: number } | undefined {
  if (threadHeight <= viewHeight) return undefined;
  const top = Math.min(1, Math.max(0, viewTop / threadHeight));
  return { top, height: Math.min(1 - top, viewHeight / threadHeight) };
}

/** Where arrow, Home and End keys move the timeline's focus from tick `i` of `n`. */
export function stepTick(i: number, key: string, n: number): number | undefined {
  if (key === "ArrowUp" || key === "ArrowLeft") return Math.max(0, i - 1);
  if (key === "ArrowDown" || key === "ArrowRight") return Math.min(n - 1, i + 1);
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return undefined;
}
