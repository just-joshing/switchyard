// What the conversation screen draws from a session's transcript, /api/state and the broker's list of
// what it made: the chat as messages and folded runs of activity, its helpers, and its Made here rows.
import { docLabel } from "../ui/docs.ts";
import { under, type Session } from "./list.ts";

/** A transcript row, as GET /api/sessions/:id/items returns it. */
export interface Item {
  kind: string; id: string; ts: string; text?: string; name?: string; detail?: string; status?: string; streaming?: boolean; superseded?: boolean;
  agentId?: string; canvas?: string; question?: string; exitCode?: number; scheduled?: number; images?: number; fresh?: boolean;
}
export interface Effort {
  id: string; name: string; scratch?: boolean; leadId?: string;
  goal?: { text: string; doneWhen?: string; steps?: { text: string; done: boolean }[]; status: "active" | "met" | "dropped" };
}

const MESSAGES = new Set(["user", "answer", "assistant", "peer"]);

/**
 * The chat's entries: each message on its own, a line where the context started fresh, and everything
 * between those as one activity run.
 */
export type Entry = { kind: "message"; item: Item } | { kind: "fresh"; item: Item } | { kind: "activity"; id: string; items: Item[] };
export function entries(items: Item[]): Entry[] {
  const out: Entry[] = [];
  for (const item of items) {
    if (item.superseded) continue;
    const last = out[out.length - 1];
    if (MESSAGES.has(item.kind)) out.push({ kind: "message", item });
    else if (item.fresh) out.push({ kind: "fresh", item });
    else if (last?.kind === "activity") last.items.push(item);
    else out.push({ kind: "activity", id: item.id, items: [item] });
  }
  return out;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** An activity run's one line: how many steps, any that failed, and what the latest one did. */
export function activityLine(items: Item[]): string {
  const failed = items.filter((i) => i.status === "error").length;
  const last = items[items.length - 1];
  const what = last.kind === "reasoning" ? "thinking" : last.kind === "shell" ? `$ ${last.detail ?? ""}` : [last.name, last.detail].filter(Boolean).join(": ") || last.text || "";
  return [plural(items.length, "step"), failed ? `${failed} failed` : "", what].filter(Boolean).join(" · ");
}

/** A worker session or a sub-agent doing part of the conversation's work. */
export interface Helper { key: string; name: string; working: boolean; failed: boolean; sessionId: string; agentId?: string }

/** The conversation's helpers: the open sessions working for it, then its sub-agents, latest state of each. */
export function helpers(id: string, sessions: Session[], items: Item[]): Helper[] {
  const workers = under(id, sessions).map((s): Helper => ({
    key: s.id, name: s.title, sessionId: s.id, failed: s.status === "failed",
    working: ["running", "starting", "recovering", "waiting"].includes(s.status) || !!s.subagentsRunning || !!s.waitingOnShells?.length,
  }));
  const agents = new Map<string, Helper>();
  for (const i of items) {
    if (i.kind !== "subagent" || !i.agentId) continue;
    agents.set(i.agentId, { key: i.agentId, name: i.name ?? "Sub-agent", sessionId: id, agentId: i.agentId, working: i.status === "running", failed: i.status === "error" });
  }
  return [...workers, ...agents.values()];
}

/** The folded helpers line: what's working by name, else how they ended. */
export function helperLine(hs: Helper[]): string {
  const working = hs.filter((h) => h.working);
  if (working.length) return `${plural(working.length, "helper")} working: ${working.map((h) => h.name).join(" · ")}`;
  const failed = hs.filter((h) => h.failed).length;
  return `${plural(hs.length, "helper")}${failed ? `, ${failed} failed` : ", all done"}`;
}

/** One entry of GET /api/sessions/:id/made (see broker/made.ts). */
export interface Made {
  kind: "pr" | "issue" | "doc" | "page" | "choices" | "file"; url: string; title?: string; sessionId: string; instanceId?: string;
  how: "made" | "linked"; at?: string; state?: string; next?: string;
}

const TAGS: Record<Made["kind"], string> = { pr: "PR", issue: "Issue", doc: "Doc", page: "Page", choices: "Choices", file: "File" };

/** How Made here shows an entry: a tag for its kind (a doc's site), its name, and where a PR or issue stands. */
export function madeRow(m: Made): { tag: string; title: string; status: string } {
  const doc = m.kind === "doc" ? docLabel(m.url) : undefined;
  const ref = /github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/(\d+)/.exec(m.url);
  const title = m.title ?? doc?.title ?? (ref ? `${ref[1]}#${ref[2]}` : m.kind === "file" ? m.url.split("/").pop()! : m.url);
  return { tag: doc?.site ?? TAGS[m.kind], title, status: m.next ?? m.state?.toLowerCase() ?? "" };
}

/**
 * The routing notes at the top of a conversation: one for each new conversation that handed its first
 * message to this one, with the button that undoes it.
 */
export function routedLines(s: Session, sessions: Record<string, Session>): { from: string; text: string; undo: string; label: string }[] {
  return (s.routed ?? []).map((r) => {
    const from = sessions[r.from]?.title ?? "a new conversation";
    return r.reopened
      ? { from: r.from, text: `Reopened ${s.title}`, undo: "Start fresh", label: `Start fresh: give “${from}” its own conversation and close this one again` }
      : { from: r.from, text: `Added to ${s.title}`, undo: "Keep separate", label: `Keep separate: give “${from}” its own conversation` };
  });
}
