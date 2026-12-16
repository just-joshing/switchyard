// An effort's goal and the decisions that shaped it, after agent tools that give agents
// first-class goals and records each change to one as a decision.
//   goal      the outcome the effort is for, and how to tell it's done; lives on the effort in state.json
//   decision  something settled that every session in the effort should follow: the user's answer to
//             a question, a plan they approved or sent back, a goal change, or a choice a session
//             recorded from the conversation. Kept in decisions.jsonl, oldest first.
// Sessions get the goal and recent decisions in their system note, and a session that's been working
// while they changed gets the changes with its next message, so nobody asks the user the same thing twice.
//   area      a long-lived effort (Home, Money) that holds many unrelated topics rather than one
//             outcome. It has no goal, and a session there sees only the decisions from its own thread
//             (itself, the sessions above it and the ones it started) plus those marked area-wide, so a
//             media pick doesn't reach a session about Switchyard. Bounded work in an area gets its own effort.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_EFFORT } from "./automations.ts";
import { parse as parseLink } from "./github.ts";
import { PORT, STATE_DIR } from "./paths.ts";
import { sameTopic } from "./topics.ts";

export type GoalStatus = "active" | "met" | "dropped";

/** A sub-goal: one part of the work, checked off as it's done. */
export interface GoalStep { text: string; done: boolean }

export interface Goal {
  /** The outcome, in a sentence or two. */
  text: string;
  /** What has to be true to call it done, so an agent can check. */
  doneWhen?: string;
  /** The parts of the work, in order, if it splits into any. */
  steps?: GoalStep[];
  status: GoalStatus;
  updatedAt: string;
  /** The session that last changed it, if one did. */
  sessionId?: string;
}

export type DecisionKind = "answer" | "plan" | "goal" | "recorded";

export interface Decision {
  id: string;
  effortId: string;
  at: string;
  kind: DecisionKind;
  /** What was decided. */
  text: string;
  /** The question it answers, for an answer or a plan. */
  question?: string;
  why?: string;
  /** For a goal change, the goal before it (absent when the goal was first set). */
  before?: Goal;
  sessionId?: string;
  /** Who recorded it: the user in Switchyard, or a session. The user made every decision but a session's goal change. */
  by: "user" | "agent";
  /** In an area, it reaches every session there, not only its own thread. */
  areaWide?: boolean;
}

// Changes to a decision are appended as lines of their own, so the file is never rewritten.
type Line = Decision | { drop: string; at: string } | { areaWide: string; value: boolean; at: string } | { follow: string; to: string; at: string };

/** At most this many decisions go to a session, newest kept, so the note stays short. */
export const NOTE_DECISIONS = 15;
const QUESTION_CHARS = 240;
const ANSWER_CHARS = 400;

/** Scratch and the automation runs' effort hold unrelated one-off work, so they have no goal or decisions. */
export function tracksGoals(effort: { id: string; scratch?: boolean }): boolean {
  return !effort.scratch && effort.id !== DEFAULT_EFFORT;
}

/** A long-lived effort with many topics and no goal; see the top of this file. */
export function isArea(effort: { area?: boolean }): boolean {
  return !!effort.area;
}

/**
 * The effort a session's goal tools act on. A session filed somewhere new stays in its old effort
 * until its model turn ends, so until then it acts on where it's going.
 */
export function goalEffortOf<E extends { id: string }>(session: { effortId: string; fileTo?: string }, efforts: E[]): E | undefined {
  const going = session.fileTo === "close" ? undefined : efforts.find((e) => e.id === session.fileTo);
  return going ?? efforts.find((e) => e.id === session.effortId);
}

/**
 * Whether a session's pending filing can be tried after this event from its main agent. A move can
 * happen at the end of any model turn, while more messages wait; a close only once the session is
 * idle, since closing stops its run.
 */
export function filingDue(event: string, fileTo: string | undefined): boolean {
  if (!fileTo) return false;
  return event === "session.idle" || (event === "assistant.turn_end" && fileTo !== "close");
}

/**
 * Why a session can't move right now, or undefined if it can. Between model turns its tools have
 * finished, so it can move while it's still running or has messages waiting; otherwise it has to
 * be stopped or done. A question, a sub-agent or a start in progress always holds it.
 */
export function moveBlocked(s: { starting: boolean; status: string; pending: number; subagents: number; outbox: number }, betweenTurns: boolean): string | undefined {
  const working = ["running", "starting", "waiting"].includes(s.status) || s.outbox > 0;
  const held = s.starting || s.pending > 0 || s.subagents > 0 || (!betweenTurns && working);
  return held ? "stop the session or let it finish before moving it" : undefined;
}

/**
 * The sessions on the same topic as `id`: itself, the sessions above it (each one's creator, by
 * create_session or the sessions API) and every session below it. Siblings stay out: two sessions
 * one coordinator started can be on different topics.
 */
export function sessionThread(id: string | undefined, creatorOf: (id: string) => string | undefined, all: Iterable<string>): Set<string> {
  const thread = new Set<string>();
  if (!id) return thread;
  thread.add(id);
  for (let p = creatorOf(id), n = 0; p && n < 20 && !thread.has(p); p = creatorOf(p), n++) thread.add(p);
  const below = (s: string) => {
    for (let p = creatorOf(s), n = 0; p && n < 20; p = creatorOf(p), n++) if (p === id) return true;
    return false;
  };
  for (const s of all) if (below(s)) thread.add(s);
  return thread;
}

/**
 * The decisions a session is shown: all of them in an ordinary effort, and in an area only those from
 * its thread, ones marked area-wide, and ones the user recorded on the effort's home page.
 */
export function decisionsFor(effort: { area?: boolean }, decisions: Decision[], thread: Set<string>): Decision[] {
  if (!isArea(effort)) return decisions;
  return decisions.filter((d) => d.areaWide || !d.sessionId || thread.has(d.sessionId));
}

/** The area-wide decisions of areas that became `topic` (Effort.topic), but `except`, which reach every conversation tagged with it. */
export function topicWide(topic: string | undefined, efforts: { id: string; area?: boolean; topic?: string }[], of: (effortId: string) => Decision[], except?: string): Decision[] {
  if (!topic) return [];
  // Several areas can share a topic, so their decisions are merged in time order.
  return efforts.filter((e) => isArea(e) && e.topic && e.id !== except && sameTopic(e.topic, topic)).flatMap((e) => of(e.id).filter((d) => d.areaWide))
    .sort((a, b) => a.at.localeCompare(b.at));
}

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

// Choices that ask for more before deciding, which settle nothing.
const NOT_A_DECISION = /^(explain|tell me) more\b|^more detail|^not sure\b|^skip\b|^cancel\b/i;

/**
 * The decision in the user's answer to a question or plan, if it settled anything. A typed answer
 * that asks something back ("is that a good idea?") isn't one, even when it also settles part of
 * it: the session is told to record that part itself.
 */
export function decisionFromAnswer(
  p: { kind: string; question?: string; choices?: string[] },
  response: { answer?: unknown; approved?: unknown; feedback?: unknown; selectedAction?: unknown },
): Pick<Decision, "kind" | "text" | "question"> | undefined {
  if (p.kind === "ask") {
    const answer = typeof response.answer === "string" ? response.answer.trim() : "";
    if (!answer || NOT_A_DECISION.test(answer)) return undefined;
    if (answer.includes("?") && !p.choices?.includes(answer)) return undefined;
    return { kind: "answer", text: answer, question: p.question };
  }
  if (p.kind === "plan") {
    const feedback = typeof response.feedback === "string" ? response.feedback.trim() : "";
    if (response.approved) return { kind: "plan", text: `Approved the plan${feedback ? `: ${feedback}` : ""}`, question: p.question };
    if (feedback) return { kind: "plan", text: `Sent the plan back: ${feedback}`, question: p.question };
  }
  return undefined;
}

// A session's own record is marked, since text a session read can steer what it records.
function line(d: Decision): string {
  const date = d.at.slice(0, 10);
  const who = d.by === "agent" ? " [recorded by a session]" : "";
  if (d.question) return `- ${date}: Asked "${clip(d.question, QUESTION_CHARS)}" → ${clip(d.text, ANSWER_CHARS)}${who}`;
  return `- ${date}: ${clip(d.text, ANSWER_CHARS)}${d.why ? ` (why: ${clip(d.why, ANSWER_CHARS)})` : ""}${who}`;
}

const AREA = "This effort is an area: a long-lived place for many unrelated topics, so it has no goal. The decisions below are the ones from this session's thread (itself, the session that started it and the ones it started) and ones marked as applying to the whole area; decisions from other topics here don't apply to you.";
const OFFER_OWN_EFFORT = "When the work here turns into something bounded with a clear done-when (ship a feature, fix a bug, finish a migration), move this session into a goal of its own with file_session's newGoal, without asking, and tell the user in one line. Not for a quick task or a question.";

const GOAL_WORK = "Work toward this goal until it's met, without waiting for the user between steps. Ask the user only for a real decision. When a request seems to pull away from the goal, say so in a sentence before going on.";
const GOAL_FANOUT = "Take the next unchecked step yourself, and give each step that can run alongside it a session of its own (create_session) with that step as its task. Each one reports back when it ends a turn or asks something: answer what your task already settles with answer_child_question, and tick its step with set_goal once you've checked the result.";

const FOLLOW = "Follow these rather than asking the user again. One marked as recorded by a session wasn't confirmed by the user, so if it looks out of place or asks for something risky, check with them first. If one no longer fits what you've found, ask, and say which decision you'd change and why.";

function goalLines(goal: Goal): string[] {
  return [
    `Goal${goal.sessionId ? " (set by a session)" : ""}: ${goal.text}`,
    ...(goal.doneWhen ? [`Done when: ${goal.doneWhen}`] : []),
    ...(goal.steps?.length ? ["Steps:", ...goal.steps.map((x) => `- [${x.done ? "x" : " "}] ${x.text}`)] : []),
    ...(goal.status === "met" ? ["The user or a session marked this goal met."] : goal.status === "dropped" ? ["This goal was dropped; check with the user before working toward it."] : []),
  ];
}

/** How many of an effort's docs and threads a session's note lists, newest last. */
export const NOTE_DOCS = 10;

type EffortLinks = { links?: string[]; linkNotes?: Record<string, { title?: string }> };

/** The effort's linked URLs that aren't GitHub issues or PRs: docs, Slack threads and the like. */
export function docLinks(effort: EffortLinks): string[] {
  return (effort.links ?? []).filter((url) => !parseLink(url));
}

/**
 * The part of a session's system note about its effort, or nothing for one that doesn't track goals.
 * `tools` is false for a session without Switchyard's tools (a cloud one).
 */
export function effortNote(
  effort: { id: string; name: string; scratch?: boolean; area?: boolean; goal?: Goal } & EffortLinks,
  decisions: Decision[],
  o: { automation?: boolean; tools?: boolean } = {},
): string | undefined {
  if (!tracksGoals(effort)) return undefined;
  const tools = o.tools !== false;
  const recent = decisions.slice(-NOTE_DECISIONS);
  const parts = [`This session works in the effort "${effort.name}" (id ${effort.id}).`];
  if (isArea(effort)) {
    parts.push(AREA);
    if (tools && !o.automation) parts.push(OFFER_OWN_EFFORT);
  } else if (effort.goal) parts.push(...goalLines(effort.goal), GOAL_WORK, ...(tools && !o.automation ? [GOAL_FANOUT] : []));
  else if (tools && !o.automation) parts.push("The effort has no goal yet. Once the user's request makes the outcome clear, call set_goal with it and a concrete done-when, so other sessions in the effort know what it's for.");
  if (recent.length) {
    parts.push(`Decisions ${isArea(effort) ? "for this session" : "made in this effort"}, oldest first${decisions.length > recent.length ? ` (the last ${recent.length} of ${decisions.length})` : ""}:`, ...recent.map(line));
    parts.push(FOLLOW);
  }
  const docs = docLinks(effort).slice(-NOTE_DOCS);
  if (docs.length) parts.push("Docs and threads kept for this effort (read one when the work needs its context):", ...docs.map((url) => {
    const title = effort.linkNotes?.[url]?.title;
    return `- ${title ? `${title}: ` : ""}${url}`;
  }));
  if (tools) {
    parts.push(`When the user settles something in conversation that other sessions here should follow (a direction, a constraint, a choice between options), call record_decision${isArea(effort) ? ", with areaWide only when it applies to every topic in the area" : ""}. Their answers to ask_user and plan approvals are recorded already, unless the answer asks you something back: then record any part it does settle yourself. Your own implementation choices aren't decisions.`);
    parts.push(`Slack threads and Notebook docs the user shares here are kept on the effort's home page. When you read one that has no name yet above, name it in a few words, or keep another doc or thread the work depends on: POST http://127.0.0.1:${PORT}/api/efforts/${effort.id}/links with JSON {"url", "title"}.`);
    if (effort.goal && !isArea(effort)) parts.push("Call set_goal when the user changes what the effort is for (with why), with steps when the work splits into parts or a step gets done, and with status \"met\" once its done-when is verified. Never mark it met on a guess.");
  }
  return parts.join("\n");
}

/** An effort's goal and its latest decisions as they stand, without the effort note's instructions, or nothing for one with neither. */
export function goalState(effort: { goal?: Goal }, decisions: Decision[]): string | undefined {
  const recent = decisions.slice(-NOTE_DECISIONS);
  const parts = [...(effort.goal ? goalLines(effort.goal) : []), ...(recent.length ? ["Decisions, oldest first:", ...recent.map(line)] : [])];
  return parts.length ? parts.join("\n") : undefined;
}

/** What a conversation tagged `topic` is told about the decisions that reach it through the topic (see topicWide), or nothing. */
export function topicDecisionsNote(topic: string | undefined, decisions: Decision[]): string | undefined {
  const recent = decisions.slice(-NOTE_DECISIONS);
  if (!topic || !recent.length) return undefined;
  return [`Decisions for every conversation tagged "${topic}", oldest first${decisions.length > recent.length ? ` (the last ${recent.length} of ${decisions.length})` : ""}:`, ...recent.map(line), FOLLOW].join("\n");
}

/**
 * What changed in the effort since a session last heard, to send with its next message, or nothing.
 * Its own goal changes and decisions are left out: it was there for them.
 */
export function changesNote(
  effort: { id: string; name: string; scratch?: boolean; area?: boolean; goal?: Goal },
  decisions: Decision[],
  seenAt: string,
  sessionId: string,
): string | undefined {
  if (!tracksGoals(effort)) return undefined;
  const fresh = decisions.filter((d) => d.at > seenAt && d.sessionId !== sessionId);
  const goalChanged = !isArea(effort) && !!effort.goal && effort.goal.updatedAt > seenAt && effort.goal.sessionId !== sessionId;
  if (!fresh.length && !goalChanged) return undefined;
  const shown = fresh.slice(-NOTE_DECISIONS);
  return [
    `(Switchyard note, not shown to the user: the effort "${effort.name}" changed since you last heard.`,
    ...(goalChanged && effort.goal ? goalLines(effort.goal) : []),
    ...(shown.length ? ["New decisions, oldest first:", ...shown.map(line)] : []),
    "Follow them from here on.)",
  ].join("\n");
}

/** What a session moved out of one effort and into another hears with its next message. */
export function movedNote(
  from: string,
  effort: { id: string; name: string; scratch?: boolean; area?: boolean; goal?: Goal },
  decisions: Decision[],
): string {
  const about = effortNote(effort, decisions, { tools: false });
  return [
    `(Switchyard note, not shown to the user: this session moved from the effort "${from}" to "${effort.name}". "${from}"'s goal and decisions no longer apply${about ? "" : `, and "${effort.name}" keeps no goal or decisions`}.`,
    ...(about ? [about] : []),
  ].join("\n") + ")";
}

/** The decisions log, decisions.jsonl in the state folder. A dropped decision stays in the file, with a line that drops it. */
export class Decisions {
  private all: Decision[] = [];
  private readonly file: string;

  constructor(file = join(STATE_DIR, "decisions.jsonl")) {
    this.file = file;
    if (!existsSync(file)) return;
    // Replayed in order: a follow line moves only the decisions recorded before it.
    for (const text of readFileSync(file, "utf8").split("\n")) {
      if (!text) continue;
      try {
        const l: Line = JSON.parse(text);
        if ("drop" in l) this.all = this.all.filter((d) => d.id !== l.drop);
        else if ("areaWide" in l && typeof l.areaWide === "string") this.all = this.all.map((d) => d.id === l.areaWide ? { ...d, areaWide: l.value || undefined } : d);
        else if ("follow" in l) this.all = this.retag(l.follow, l.to);
        else this.all.push(l as Decision);
      } catch {}
    }
  }

  private retag(sessionId: string, effortId: string): Decision[] {
    return this.all.map((d) => d.sessionId === sessionId && !d.areaWide ? { ...d, effortId } : d);
  }

  /**
   * Moves the decisions a session recorded, except area-wide ones, to the effort it moved to. Only for a
   * session leaving an area, where they were its own thread's; in a goal effort they belong to the goal.
   */
  follow(sessionId: string, effortId: string): number {
    const moving = this.all.filter((d) => d.sessionId === sessionId && !d.areaWide && d.effortId !== effortId).length;
    if (!moving) return 0;
    this.all = this.retag(sessionId, effortId);
    appendFileSync(this.file, `${JSON.stringify({ follow: sessionId, to: effortId, at: new Date().toISOString() })}\n`);
    return moving;
  }

  /** The effort's decisions, oldest first. */
  of(effortId: string): Decision[] {
    return this.all.filter((d) => d.effortId === effortId);
  }

  add(d: Omit<Decision, "id" | "at">): Decision {
    const full: Decision = { id: randomUUID(), at: new Date().toISOString(), ...d };
    this.all.push(full);
    appendFileSync(this.file, `${JSON.stringify(full)}\n`);
    return full;
  }

  /** Marks a decision as reaching every session in its area, or only its own thread. Returns it, or nothing if there's no such decision. */
  setAreaWide(id: string, value: boolean): Decision | undefined {
    const i = this.all.findIndex((x) => x.id === id);
    if (i < 0) return undefined;
    this.all[i] = { ...this.all[i], areaWide: value || undefined };
    appendFileSync(this.file, `${JSON.stringify({ areaWide: id, value, at: new Date().toISOString() })}\n`);
    return this.all[i];
  }

  /** Takes a decision out, for one recorded by mistake. Returns its effort, or nothing if there's no such decision. */
  drop(id: string): string | undefined {
    const d = this.all.find((x) => x.id === id);
    if (!d) return undefined;
    this.all = this.all.filter((x) => x !== d);
    appendFileSync(this.file, `${JSON.stringify({ drop: id, at: new Date().toISOString() })}\n`);
    return d.effortId;
  }
}

/** An effort a session could be filed under, as the filing note lists it. */
export type FilingTarget = { id: string; name: string; scratch?: boolean; area?: boolean; goal?: Goal; under?: string; archivedAt?: string };

/** Another open session the filing note lists, so a new one can tell whether it repeats it. */
export type OpenSession = { id: string; title: string; effort: string; lastActiveAt: string; topic?: string };

/** At most this many open sessions are listed for filing. */
export const NOTE_SESSIONS = 30;

/** Finished conversations closed within this long are listed for filing, at most NOTE_FINISHED of them, so a task that comes back reopens its conversation. */
export const FINISHED_MS = 14 * 86_400_000;
export const NOTE_FINISHED = 15;

/** At most this many goals are listed for filing, newest first, so the note stays short. */
export const NOTE_GOALS = 25;

const listed = (heading: string, xs: OpenSession[]) =>
  xs.length ? [heading, ...xs.map((x) => `- ${clip(x.title, 120)} (id ${x.id}) in ${x.effort}${x.topic ? `, topic ${x.topic}` : ""}, last active ${x.lastActiveAt.slice(0, 10)}`)] : [];

/**
 * Tells a new session to put itself where it belongs once its first reply shows what it's about, so
 * the user can start every session in the same place. Areas and active goals are listed by id.
 */
export function filingNote(here: { id: string; name: string }, efforts: FilingTarget[], open: OpenSession[] = [], leads: Record<string, string> = {}, finished: OpenSession[] = []): string {
  const kept = efforts.filter((e) => !e.archivedAt && tracksGoals(e));
  const areas = kept.filter(isArea);
  const goals = kept.filter((e) => !isArea(e) && e.goal?.status === "active").slice(-NOTE_GOALS).reverse();
  const areaName = (id?: string) => areas.find((a) => a.id === id)?.name;
  const leadOf = (e: { id: string }) => (leads[e.id] ? `, lead ${leads[e.id]}` : "");
  return [
    `Switchyard files sessions so the user never has to pick where one starts. This one started in "${here.name}". Once you know what it's about (usually after reading the first message), call file_session once, without asking the user.`,
    "First check the open sessions below for one on the same topic. If one is clearly doing this same task (the user likely forgot it, or wants to carry on), hand the task over with `continueIn` and a handoff holding the user's request and anything you found: that session gets it as a message, and this one closes when your turn ends. If one is on a related topic but this is new work, read what it learned (GET http://127.0.0.1:" + PORT + "/api/sessions/<id>/items) before starting, say which session you drew on, and file as below. When unsure whether it's the same task, treat it as new.",
    ...(finished.length ? ["If this is clearly the same task as one of the recently finished conversations below (say, the bug it fixed came back), hand it over the same way with `continueIn`: that reopens it, with its history."] : []),
    "Otherwise use the first of these that fits:",
    "- It serves one of the active goals below, or is an ongoing topic in one of the areas below. If that effort has a lead (its one conversation with the user, listed below as \"lead <id>\"), hand the task to the lead: `continueIn` the lead's id, with a handoff holding the user's request and anything you found. This session closes when your turn ends, and the user's window follows to the lead. If it has no lead, `to` that effort's id: this session becomes its lead, and carries on with the task there.",
    "- It's bounded work with a clear done-when (ship a feature, fix a bug, finish a migration, get something working): `newGoal`, with a short name, the goal, its done-when, steps if it splits into parts, and the area it belongs under. This session becomes the new goal's lead.",
    "- It's a quick question or a one-off: `loose`.",
    "Tell the user in one line where you filed it or who you handed it to. The move happens when your turn ends, so carry on with the task unless you handed it over.",
    ...(goals.length ? ["Active goals:", ...goals.map((e) => `- ${e.name} (id ${e.id})${areaName(e.under) ? ` in ${areaName(e.under)}` : ""}${leadOf(e)}: ${clip(e.goal!.text, 160)}`)] : []),
    ...(areas.length ? ["Areas:", ...areas.map((e) => `- ${e.name} (id ${e.id})${leadOf(e)}`)] : []),
    ...listed("Open sessions, most recently active first:", open),
    ...listed("Recently finished conversations:", finished),
  ].join("\n");
}
