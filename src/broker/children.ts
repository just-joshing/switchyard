// What a session can see and answer of the questions waiting in the sessions it created, directly
// or through its children. Only ask_user questions can be answered this way; forms, plans and
// permission requests stay with the user.
import { pickAnswer } from "./choices.ts";
import { PORT } from "./paths.ts";
import type { Item } from "./transcript.ts";

/** Whether `ancestor` created `id`, or created a session that did, and so on up the tree. */
export function descendsFrom(id: string, ancestor: string, parentOf: (id: string) => string | undefined): boolean {
  let p = parentOf(id);
  for (let n = 0; p && n < 20; n++, p = parentOf(p)) if (p === ancestor) return true;
  return false;
}

type Ask = { requestId: string; kind: string; question: string; choices?: string[]; allowFreeform?: boolean };

/**
 * The answer an agent gave, as ask_user takes it: one of the choices if it names one (with or
 * without its "(Recommended)"), otherwise its own words if the question allows them.
 */
export function agentAnswer(ask: Ask, answer: string): { answer: string; wasFreeform: boolean } | string {
  const text = answer.trim();
  if (!text) return "The answer is empty.";
  return pickAnswer(ask, text, text) ?? `That isn't one of the choices, and this question takes only those: ${(ask.choices ?? []).map((c) => JSON.stringify(c)).join(", ")}.`;
}

/** Picks the question to answer: the one named, or the only ask waiting. */
export function whichAsk(asks: Ask[], requestId?: string): Ask | string {
  if (requestId) return asks.find((a) => a.requestId === requestId) ?? "That session has no such question waiting; list them again with child_questions.";
  if (asks.length === 1) return asks[0];
  return asks.length ? "That session has several questions waiting; name one by its requestId from child_questions." : "That session has no question waiting.";
}

const REPLY_CHARS = 12_000;

export const sessionUrl = (id: string) => `http://127.0.0.1:${PORT}/s/${id}`;
/** A markdown link on a session's name, the way agents should mention one to the user. */
export const mdLink = (text: string, id: string) => `[${text.replace(/[[\]]/g, "\\$&")}](${sessionUrl(id)})`;
/** How to mention a session to the user: its link on its name, never a bare address. */
export const linkTip = (title: string, id: string) => `When you mention it to the user, put the link on its name or the words that mean it, like ${mdLink(title, id)} or ${mdLink("the worker", id)}, never a bare address.`;

/**
 * What a session hears when one it started ends a turn: who, and the reply the turn ended on (every
 * assistant message after its last tool call, tables included). A lead is told to pass it on unchanged.
 */
export function childDoneNote(title: string, id: string, reply: string | undefined, toLead = false, unwoken = false): string {
  const text = reply?.trim();
  const whole = `GET http://127.0.0.1:${PORT}/api/sessions/${id}/reply`;
  const shown = !text ? "It ended without a reply." : text.length > REPLY_CHARS ? `Its reply, cut to ${REPLY_CHARS} characters (${whole} returns all of it):\n\n${text.slice(0, REPLY_CHARS)}…` : `Its reply:\n\n${text}`;
  const next = toLead && text
    ? "Check the result against what you asked for. Then give the user its reply word for word, tables and lists included: don't shorten, merge or reword it. Add at most one line of your own, such as what you checked or what you'll do next. Then compare the goal's unchecked steps against what has landed, and start a worker for every step that's now unblocked or can run alongside the running ones."
    : "Check the result against what you asked for before acting on it.";
  const parked = unwoken ? `\n\nHeads up: it says it's waiting on something, but nothing is set to wake it: no schedule, watch, PR watcher, background command or session of its own still running. It stays idle until someone messages it, so check on it yourself or tell it to book a check.` : "";
  return `The session you started, "${title}" (${id}), finished a turn. ${shown}${parked}\n\n${next} ${linkTip(title, id)}`;
}

const WAITING = /\b(waiting (on|for)|I('ll)? wait (on|for)|wait(s|ing)? until|still running|(is|are) running|in progress|(once|when|after) (it|they|that|this|the [\w -]{1,40}?) (comes? back|finish(es)?|completes?|reports?|returns?|is done|pass(es)?|lands?)|I'll (check back|come back|follow up))\b/i;

/**
 * Whether a turn's reply ends by saying it waits on something to finish, as "The review is running. I'll land once it comes back." does.
 * A reply's "Next:" line says who moves next, so when there is one only it counts: a finished
 * report's "the live broker is running it" or "while a handover is in progress" isn't a wait.
 */
export function saysWaiting(reply: string | undefined): boolean {
  if (!reply) return false;
  const next = reply.match(/^\W*Next:.*$/gim)?.at(-1);
  return WAITING.test(next ?? reply.trim().slice(-600));
}

/** What a session hears when one it started asks the user something it might be able to answer. */
export function childAskNote(title: string, id: string, question: string, choices: string[] | undefined, canvases: Shown[] = [], said: string[] = []): string {
  const listed = choices?.length ? ` Choices: ${choices.map((c) => JSON.stringify(c)).join(", ")}.` : "";
  return `The session you started, "${title}" (${id}), is waiting on a question: ${question}${listed}${canvasesNote(canvases)}${saidNote(said)}\n\nIf your task or the user's instructions already settle it, answer with answer_child_question. Otherwise leave it for the user, who sees it too.`;
}

type Shown = { title: string; url?: string };

/** The canvases a waiting session has open, which Switchyard shows beside a question that passes it on. */
export function canvasesNote(canvases: Shown[]): string {
  if (!canvases.length) return "";
  const list = canvases.map((c) => `"${c.title}"${c.url ? ` (${c.url})` : ""}`).join(", ");
  return ` It has ${canvases.length === 1 ? "a canvas" : "canvases"} open for this: ${list}. If you ask the user about it in this turn, Switchyard shows ${canvases.length === 1 ? "it" : "them"}, live, beside your question, so don't copy or screenshot ${canvases.length === 1 ? "it" : "them"}.`;
}

const SAID_MAX = 5;
const SAID_CHARS = 1500;

/**
 * What the user said in a session after its creator last heard from it: messages they typed and
 * questions they answered there. A creator passing on that session's question needs this context.
 * Without a last-heard time, a session its creator started skips its first message, the creator's own prompt.
 */
export function userSaid(items: Item[], since: string | undefined, startedByCreator: boolean): string[] {
  const own = items.filter((i) => !i.superseded && ((i.kind === "user" && !i.scheduled) || i.kind === "answer") && i.text?.trim());
  const first = !since && startedByCreator ? own.find((i) => i.kind === "user") : undefined;
  const clip = (t: string) => (t.length > SAID_CHARS ? `${t.slice(0, SAID_CHARS)}…` : t);
  return own.filter((i) => i !== first && (!since || i.ts > since)).slice(-SAID_MAX)
    .map((i) => (i.kind === "answer" ? `answered "${clip(i.detail ?? i.question ?? "")}": ${clip(i.text!)}` : clip(i.text!)));
}

/** Puts userSaid's lines into a note, so the creator passes on a question with what the user already told the session. */
export function saidNote(said: string[]): string {
  if (!said.length) return "";
  return `\n\nThe user told it directly, since you last heard from it (oldest first):\n${said.map((s) => `- ${s.replace(/\n+/g, " ")}`).join("\n")}\nKeep this in mind when you ask the user, so they needn't repeat it.`;
}

/**
 * What a session's ask_user returns when the question it passed on from a session it started ended
 * some other way: the user answered it there, an agent did, its default did, or it was dropped.
 */
export function relayEndedNote(title: string, id: string, how: { by: "user" | "agent" | "auto"; answer: string } | undefined): string {
  const who = `"${title}" (${id})`;
  const what = !how ? `${who} stopped waiting on this question`
    : how.by === "user" ? `The user already answered this in ${who} itself: ${JSON.stringify(how.answer)}`
    : how.by === "auto" ? `Switchyard answered ${who}'s question with its default, ${JSON.stringify(how.answer)}, when its deadline passed`
    : `${who}'s question was already answered: ${JSON.stringify(how.answer)}`;
  return `(Switchyard, not the user: ${what}. Nothing needs passing on, so don't ask again.)`;
}
