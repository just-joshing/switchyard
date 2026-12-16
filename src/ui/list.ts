// The one list: every open top-level conversation once, sorted by what wants the user. Workers and
// sessions another one started get no row; their questions and work show on their top conversation.
import { listWindow, topicSlug, topicWindow, windowTopic } from "./links.ts";
import type { Prompt, Watch } from "./checks.ts";

export type Status = "parked" | "starting" | "idle" | "running" | "waiting" | "failed" | "recovering";
export interface Question { requestId: string; kind: "ask" | "form" | "plan" | "permission"; text: string; ts: string; choices?: string[] }
/** The fields of /api/state's sessions this UI reads. */
export interface Session {
  id: string; title: string; status: Status; parentId?: string; adoptedBy?: string; startedBy?: string; intent?: string;
  questions?: Question[]; unread?: boolean; resultWaiting?: string; subagentsRunning?: number; waitingOnShells?: string[];
  todos?: { open: number; done: number }; createdAt: string; lastActiveAt: string; closedAt?: string; topic?: string; startedIn?: string;
  /** Set by the broker on top-level conversations (see broker/conversation.ts). */
  conversation?: { line: string; live: boolean; kept?: true; doneAt?: string };
  model?: string; effort?: string; context?: string;
  watches?: Watch[]; prompts?: Prompt[]; live?: boolean; pending?: number;
  effortId?: string; canvases?: { instanceId: string; title: string; url?: string; closed?: boolean; from?: string }[];
  outbox?: { id?: string; messageId?: string; text: string; delivery: "next" | "after" }[]; elsewhere?: number; made?: number;
  /** New conversations that handed their first message to this one; reopened when this one had been closed. */
  routed?: { from: string; at: string; reopened?: boolean }[];
}

export type Group = "needs" | "finished" | "working" | "kept" | "done";
export const GROUPS: { id: Group; label: string }[] = [
  { id: "needs", label: "Needs you" }, { id: "finished", label: "Finished" }, { id: "working", label: "Working" }, { id: "kept", label: "Kept" }, { id: "done", label: "Done" },
];
/** How long a done conversation stays under Finished offering Close or Keep, then in Done, after it was last looked at. */
const OFFER_MS = 3_600_000;
const DONE_MS = 7 * 86_400_000;
/** A question waiting on the user, with the session that asked it, which may be one of the conversation's workers. */
export interface Ask extends Question { sessionId: string }
export interface Row { id: string; title: string; group: Group; line: string; asks: Ask[]; unread: boolean; failed: boolean; offerClose?: boolean; href?: string; mark?: string; topic?: string;
  /** Under Working with nothing running: it waits on a schedule, watch, PR or open goal. */
  waiting?: boolean }
/** A report from a run that changed things on its own, as broker/improvements.ts stores it. */
export interface Report {
  id: string; at: string; run?: string; readAt?: string;
  items: { what: string; why: string; links: { label: string; url: string }[]; undo?: string; undoSession?: string }[];
}

type Creators = Pick<Session, "id" | "parentId" | "adoptedBy" | "startedBy" | "closedAt">;

const WORKING = new Set<Status>(["running", "starting", "recovering", "waiting"]);
const busy = (s: Session) => WORKING.has(s.status) || !!s.subagentsRunning || !!s.waitingOnShells?.length;

const openById = <S extends Creators>(sessions: S[]) => new Map(sessions.filter((s) => !s.closedAt).map((s) => [s.id, s]));
/** Whoever took the session on or started it, while that's still open. */
const creator = <S extends Creators>(s: Creators, open: Map<string, S>) => [s.adoptedBy, s.parentId, s.startedBy].map((id) => id && open.get(id)).find(Boolean);

/** The open sessions working for this one, at any depth: those it started, those they started, and so on. */
export function under<S extends Creators>(id: string, sessions: S[]): S[] {
  const open = openById(sessions);
  return [...open.values()].filter((s) => {
    const seen = new Set([s.id]);
    for (let at = creator(s, open); at && !seen.has(at.id); at = creator(at, open)) {
      if (at.id === id) return true;
      seen.add(at.id);
    }
    return false;
  });
}

/**
 * Each open session's top conversation: up through whoever took it on or started it, while that's
 * still open, in the broker's order (creatorId in broker/leads.ts). Sessions caught in a loop of
 * creators each keep their own row, so none of them drops out of the list.
 */
export function topOf(sessions: Creators[]): Map<string, string> {
  const open = openById(sessions);
  const up = (s: Creators) => creator(s, open);
  const tops = new Map<string, string>();
  for (const s of open.values()) {
    let at = s;
    const seen = new Set([s.id]);
    for (let next = up(at); next; next = up(at)) {
      if (seen.has(next.id)) { at = s; break; }
      seen.add(next.id);
      at = next;
    }
    tops.set(s.id, at.id);
  }
  return tops;
}

export function ago(iso: string, now: number): string {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / (24 * 60))}d ago`;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const join = (...parts: string[]) => parts.filter(Boolean).join(" · ");

/**
 * Which group a conversation goes in and its one-line status, from the broker's state for it, or
 * worked out from the conversation and the sessions under it when the broker sent none. Undefined
 * once it has been in Done for a week.
 */
export function describe(top: Session, under: Session[], now: number): { group: Group; line: string; offerClose?: boolean; waiting?: boolean } | undefined {
  const c = top.conversation;
  if (!c) return fallback(top, under, now);
  const since = (line: string) => join(line, ago(top.lastActiveAt, now));
  if (busy(top) || under.some(busy)) return { group: "working", line: c.line };
  if ([top, ...under].some((s) => s.status === "failed")) return { group: "needs", line: since(c.line) };
  if ([top, ...under].some((s) => s.resultWaiting) || top.unread) return { group: "finished", line: c.live ? c.line : since(c.line) };
  if (c.live) return { group: "working", line: c.line, waiting: true };
  if (c.kept) return { group: "kept", line: since(c.line) };
  const doneFor = c.doneAt ? now - Date.parse(c.doneAt) : 0;
  if (doneFor < OFFER_MS) return { group: "finished", line: since(c.line || "done"), offerClose: true };
  if (doneFor > DONE_MS) return undefined;
  return { group: "done", line: since(c.line) };
}

function fallback(top: Session, under: Session[], now: number): { group: Group; line: string } {
  const helpers = under.filter(busy).length + (top.subagentsRunning ?? 0);
  const total = top.todos ? top.todos.open + top.todos.done : 0;
  const steps = total > 1 ? `${top.todos!.done} of ${total} steps done` : "";

  if (top.status === "failed") return { group: "needs", line: join("failed", ago(top.lastActiveAt, now)) };
  if (busy(top) || helpers) {
    const doing = top.status === "starting" ? "starting" : top.status === "recovering" ? "reconnecting"
      : WORKING.has(top.status) ? top.intent ?? "working" : "";
    return { group: "working", line: join(doing, steps, helpers ? `${plural(helpers, "helper")} working` : "") };
  }
  if (top.resultWaiting) return { group: "finished", line: `${top.resultWaiting} finished · reply to pick it up` };
  if (top.unread) return { group: "finished", line: join(`finished ${ago(top.lastActiveAt, now)}`, steps) };
  return { group: "done", line: join(total > 1 && top.todos!.open ? `${plural(top.todos!.open, "step")} left` : "", ago(top.lastActiveAt, now)) };
}

/**
 * The one "Switchyard got better" row: under Finished while any report is unread, counting their
 * changes, then in the Done fold for a week after the last one was read. No reports, no row.
 */
export function betterRow(reports: Report[], now: number): { row: Row; at: string } | undefined {
  const unread = reports.filter((r) => !r.readAt);
  const read = reports.filter((r) => r.readAt && now - Date.parse(r.readAt) < DONE_MS);
  const shown = unread.length ? unread : read;
  if (!shown.length) return;
  const latest = shown.reduce((a, b) => (a.at > b.at ? a : b));
  const changes = shown.reduce((n, r) => n + r.items.length, 0);
  const row: Row = {
    id: "better", title: "Switchyard got better", group: unread.length ? "finished" : "done", href: "/better", mark: "✦",
    line: join(plural(changes, "change"), ago(latest.at, now)), asks: [], unread: unread.length > 0, failed: false, offerClose: false,
  };
  return { row, at: unread.length ? latest.at : read.map((r) => r.readAt!).sort().at(-1)! };
}

/** The list's rows, each group in its own order: questions oldest first, work in progress newest first, the rest by last activity. */
export function rows(sessions: Session[], now = Date.now(), reports: Report[] = []): Row[] {
  const tops = topOf(sessions);
  const under = new Map<string, Session[]>();
  for (const s of sessions) {
    const top = tops.get(s.id);
    if (top && top !== s.id) under.set(top, [...(under.get(top) ?? []), s]);
  }

  const out = sessions.filter((s) => tops.get(s.id) === s.id).map((top) => {
    const family = under.get(top.id) ?? [];
    const asks = [top, ...family].flatMap((s) => (s.questions ?? []).map((q) => ({ ...q, sessionId: s.id }))).sort((a, b) => a.ts.localeCompare(b.ts));
    const shown = describe(top, family, now);
    if (!shown) return undefined;
    const { group, line, offerClose, waiting } = shown;
    const row: Row = { id: top.id, title: top.title, group: asks.length ? "needs" : group, line, asks, unread: !!top.unread, failed: [top, ...family].some((s) => s.status === "failed"), offerClose: !asks.length && offerClose, ...(waiting && !asks.length ? { waiting } : {}), ...(top.topic ? { topic: top.topic } : {}) };
    // Working rows keep their place while they work, so the list doesn't shuffle under the pointer.
    const at = row.group === "needs" ? asks[0]?.ts ?? top.lastActiveAt : row.group === "working" ? top.createdAt : top.lastActiveAt;
    return { row, at };
  }).filter((o) => !!o);
  const better = betterRow(reports, now);
  if (better) out.push(better);

  const rank = Object.fromEntries(GROUPS.map((g, i) => [g.id, i]));
  out.sort((a, b) => rank[a.row.group] - rank[b.row.group] || (a.row.group === "needs" ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
  return out.map((o) => o.row);
}

/**
 * The rows a window shows: a topic window its topic's, and the list window (links.ts) those whose
 * topic has no open window. Every window shows what needs the user, and keeps the conversations in
 * `stay` (the one on screen, ones typed in there) even when their topic is shown elsewhere. A page
 * that isn't a window, like the phone's, shows every row.
 */
export function shownIn(rows: Row[], window: string | undefined, open: string[], stay: Set<string>): Row[] {
  if (!window) return rows;
  const mine = windowTopic(window);
  const rest = listWindow(open) === window || !open.includes(window);
  const elsewhere = (topic?: string) => !!topic && topicWindow(topic) !== window && open.includes(topicWindow(topic));
  return rows.filter((r) => r.group === "needs" || stay.has(r.id) || (mine && r.topic && topicSlug(r.topic) === mine) || (rest && !elsewhere(r.topic)));
}
