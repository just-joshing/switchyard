// What the sidebar lists: what each session wants from you, which of an effort's sessions stay in
// view while its quiet ones fold away, and where a count at the top jumps to.

type SessionState = {
  id: string; parentId?: string; status: string; pending: number; resultWaiting?: string; quiet?: boolean;
  unread?: boolean; elsewhere?: number; background?: string[]; cloud?: { running: boolean }[]; lastActiveAt: string;
  startedBy?: string; adoptedBy?: string; schedules?: number; userAt?: string; viewedAt?: string; createdAt?: string;
};

/** How long a session you opened or messaged, or one started from a session you can see, stays out of the fold. */
export const RECENT_MS = 24 * 3_600_000;

/** The session a session hangs under in the list: the one that created it, as a sub-session or through the sessions API, or the lead that took it on. */
export const creatorOf = (s: SessionState): string | undefined => s.adoptedBy ?? s.parentId ?? s.startedBy;

export type Want = "need" | "failed" | "working" | "new";

/** What a session is asking of you: an answer, a look at a failure, nothing yet, or a read of what it finished or a background result. */
export function want(s: SessionState): Want | undefined {
  if (s.pending || s.status === "waiting") return "need";
  if (s.status === "failed") return "failed";
  if (s.status === "running" || s.status === "starting" || s.elsewhere) return "working";
  if (s.unread || (s.resultWaiting && !s.quiet)) return "new";
  return undefined;
}

/** What a row's right-hand mark asks of you, in order of urgency. */
export type Ask = "need" | "failed" | "result" | "unread";
const ASK_ORDER: Ask[] = ["need", "failed", "result", "unread"];

/** The most urgent thing a session wants from you, or nothing. A quiet result is one the session handles itself. */
export function ask(s: { status: string; pending?: number; resultWaiting?: string; quiet?: boolean; unread?: boolean }): Ask | undefined {
  if (s.pending || s.status === "waiting") return "need";
  if (s.status === "failed") return "failed";
  if (s.resultWaiting && !s.quiet) return "result";
  if (s.unread) return "unread";
  return undefined;
}

/** The most urgent of several asks, for a parent over its children or an effort over its sessions. */
export const firstAsk = (asks: (Ask | undefined)[]): Ask | undefined => ASK_ORDER.find((a) => asks.includes(a));

/** What a row's left-hand light shows: the status while it works or is parked, and "idle" for everything else, waiting on you included. */
export function doing(s: { status: string; elsewhere?: number }): "running" | "starting" | "recovering" | "parked" | "idle" {
  if (s.elsewhere) return "running";
  return s.status === "running" || s.status === "starting" || s.status === "recovering" || s.status === "parked" ? s.status : "idle";
}

const within = (iso: string | undefined, now: number) => !!iso && now - Date.parse(iso) < RECENT_MS;

// Worth keeping in view: it wants something, it's still doing something you'd want to see (a
// detached command, a cloud task, a schedule), or you opened or messaged it recently.
const kept = (s: SessionState, now: number) => !!want(s) || !!s.background?.length || !!s.cloud?.some((c) => c.running)
  || !!s.schedules || within(s.userAt, now) || within(s.viewedAt, now);

/**
 * The sessions an effort lists while its quiet ones are folded: anything kept in view, the sessions
 * in `pinned` (the one open and the one you last had open here), the creators of any of those, so
 * the tree stays whole, and sessions a listed session started in the last day, so new work appears
 * beside where it came from. `folded` counts the sessions left out, sub-sessions included.
 */
export function inView(sessions: SessionState[], pinned: (string | undefined)[] = [], now = Date.now()): { shown: Set<string>; folded: number } {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const shown = new Set<string>();
  const show = (s: SessionState) => {
    for (let at: SessionState | undefined = s; at && !shown.has(at.id); at = byId.get(creatorOf(at) ?? "")) shown.add(at.id);
  };
  for (const s of sessions) if (kept(s, now) || pinned.includes(s.id)) show(s);
  for (let grew = true; grew;) {
    grew = false;
    for (const s of sessions) {
      const by = creatorOf(s);
      if (!shown.has(s.id) && by && shown.has(by) && within(s.createdAt, now)) { shown.add(s.id); grew = true; }
    }
  }
  return { shown, folded: sessions.filter((s) => !shown.has(s.id)).length };
}

/** Counts by what the sessions want, for an effort's row or the counts at the top. */
export function tally(sessions: SessionState[]): Record<Want, number> {
  const t: Record<Want, number> = { need: 0, failed: 0, working: 0, new: 0 };
  for (const s of sessions) {
    const w = want(s);
    if (w) t[w]++;
  }
  return t;
}

/** The session a count jumps to: the one after the open session among those it counts, newest first, wrapping round. */
export function nextOf<T extends SessionState>(sessions: T[], match: (s: T) => boolean, openId?: string): T | undefined {
  const list = sessions.filter(match).sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  const at = list.findIndex((s) => s.id === openId);
  return list[(at + 1) % list.length];
}

/** The sidebar's effort order: Scratch first, then the rest as they come. */
export function railOrder<T extends { scratch?: boolean }>(efforts: T[]): T[] {
  return [...efforts.filter((e) => e.scratch), ...efforts.filter((e) => !e.scratch)];
}

/** Puts each goal filed under an area straight after that area, keeping the order otherwise. */
export function nestUnder<T extends { id: string; under?: string }>(efforts: T[]): T[] {
  const ids = new Set(efforts.map((e) => e.id));
  const sits = (e: T) => !!e.under && e.under !== e.id && ids.has(e.under);
  const out: T[] = [];
  for (const e of efforts) {
    if (sits(e)) continue;
    out.push(e, ...efforts.filter((c) => sits(c) && c.under === e.id));
  }
  return out;
}

/** A GitHub PR or issue address in a title, cut to `repo#123`, so a run named after a link fits its row. */
export const shortenLinks = (title: string): string =>
  title.replace(/https?:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/(?:pull|issues)\/(\d+)[^\s)]*/g, "$1#$2");

/** The sidebar's icon bar: its fixed places, then a tab per add-on (a Page pinned to the bar). Extensions and add-ons fill the window; the rest list something in the column beside the bar. */
export type Tab = "inbox" | "efforts" | "automations" | "terminals" | "extensions" | `addon:${string}`;
export const hasList = (tab: Tab): boolean => tab !== "extensions" && !tab.startsWith("addon:");

/** The tab a place in the app sits under: the Automations page and its runs under Automations, an add-on under its own, any effort under Efforts. */
export function tabFor(effortId: string | undefined, places: { terminal: string; automations: string; runs: string; extensions: string; addon: string }): Tab {
  if (effortId === places.automations || effortId === places.runs) return "automations";
  if (effortId === places.terminal) return "terminals";
  if (effortId === places.extensions) return "extensions";
  if (effortId?.startsWith(places.addon)) return `addon:${effortId.slice(places.addon.length)}`;
  return "efforts";
}

/**
 * The icon bar's buttons in the order you arranged them. `saved` is that order as tab ids, kept by
 * the broker. A fixed place missing from it goes straight after the place it follows by default
 * (first, if none); an add-on missing from it goes at the end. Ids for tabs that aren't there now are skipped.
 */
export function barOrder<T extends { id: string }>(tabs: T[], saved: readonly string[] = []): T[] {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const out = [...new Set(saved)].filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  if (!out.length) return tabs;
  const placed = new Set(out.map((t) => t.id));
  const late: T[] = [];
  tabs.forEach((t, i) => {
    if (placed.has(t.id)) return;
    placed.add(t.id);
    if (t.id.startsWith("addon:")) return late.push(t);
    const before = tabs.slice(0, i).findLast((b) => placed.has(b.id) && !b.id.startsWith("addon:"));
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, t);
  });
  return [...out, ...late];
}

/** `order` with `id` moved to sit just before or just after `target`. */
export function moveTab(order: readonly string[], id: string, target: string, after: boolean): string[] {
  if (id === target) return [...order];
  const out = order.filter((x) => x !== id);
  const at = out.indexOf(target);
  if (at < 0) return [...order];
  out.splice(at + (after ? 1 : 0), 0, id);
  return out;
}

/**
 * The order to save once the bar reads `next`: `next`, plus each id in `saved` for a tab that isn't
 * there now, kept after whatever came before it, so an add-on turned off or removed gets its slot
 * back when it returns. Empty when that's just the default order.
 */
export function orderToSave(saved: readonly string[], next: readonly string[], defaults: readonly string[]): string[] {
  const out = [...next];
  saved.forEach((id, i) => {
    if (out.includes(id)) return;
    const before = saved.slice(0, i).findLast((x) => out.includes(x));
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, id);
  });
  return out.length === defaults.length && out.every((id, i) => id === defaults[i]) ? [] : out;
}

/** A tab's badge: how many things there want something from you, in the color of the most urgent. */
export function badge(asks: (Ask | undefined)[]): { n: number; tone?: Ask } {
  return { n: asks.filter(Boolean).length, tone: firstAsk(asks) };
}

type Asking = { id: string; questions?: { ts: string }[] };

/** When of each request a session waits on you for, the order Waiting on you lists them in. */
export const askedAt = (s: Asking): string[] => s.questions?.map((q) => q.ts) ?? [];

/** The session to open on switching to Waiting on you: the oldest question's, unless the one on screen asks too. */
export function inboxOpens<T extends Asking>(sessions: T[], shownId?: string): T | undefined {
  if (sessions.some((s) => s.id === shownId && askedAt(s).length)) return undefined;
  let first: { s: T; ts: string } | undefined;
  for (const s of sessions) for (const ts of askedAt(s)) if (!first || ts < first.ts) first = { s, ts };
  return first?.s;
}
