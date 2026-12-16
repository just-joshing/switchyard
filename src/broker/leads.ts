// An effort's lead: the one conversation the user types to for that effort. It does small work
// itself, starts workers (sessions nested under it) for long or parallel work, and answers their
// questions from the effort's goal and decisions, so only real decisions reach the user.
//   lead     Effort.leadId names it. Scratch and Automation runs never have one, nor does an archived effort.
//   worker   a session whose creator chain (parentId, startedBy, adoptedBy) reaches a live lead.
//   adopted  a session that was already open at the top level of the effort when its lead started;
//            adoptedBy marks it without touching how it was started, so undoing it is dropping the field.
// A worker's ask_user question is held for its lead first (see holdsAsk), and reaches the user only
// if the lead hasn't answered it within LEAD_HOLD_MS, or the lead closes or fails.
import { canvasesNote, descendsFrom, linkTip, mdLink, saidNote, sessionUrl } from "./children.ts";
import { PORT } from "./paths.ts";

/** How long a worker's question waits for its lead before it reaches the user. */
export const LEAD_HOLD_MS = Number(process.env.SWITCHYARD_LEAD_HOLD_SECONDS ?? 600) * 1000;

type Creators = { parentId?: string; startedBy?: string; adoptedBy?: string };

/** The session a session reports to: the lead that adopted it (only ever one whose creator had gone), else the one that created it. */
export const creatorId = (r: Creators | undefined): string | undefined => r?.adoptedBy ?? r?.parentId ?? r?.startedBy;

/**
 * Which session close_session closes: one this session created or adopted, or one below those, by id or
 * by its exact name among them. The runtime's own close_session finds only sessions it's running that
 * it created itself, so it fails for a parked worker and for one a lead adopted. A string is why not.
 */
export function closeTarget<T extends Creators & { id: string; title?: string; closedAt?: string }>(sessions: T[], callerId: string, idOrName: string): T | string {
  const recOf = (id: string) => sessions.find((s) => s.id === id);
  const below = sessions.filter((s) => descendsFrom(s.id, callerId, (id) => creatorId(recOf(id))));
  const key = idOrName.trim();
  const named = below.filter((s) => s.title === key);
  const target = recOf(key) ?? (named.length === 1 ? named[0] : undefined);
  if (!target) return named.length > 1 ? `${named.length} of your sessions are named "${key}"; give its id.` : `No session "${key}".`;
  if (!below.includes(target)) return "You can only close sessions you created or adopted, or ones they created.";
  return target;
}

/** The nearest live lead above a session, following its creators up; none for a session that is itself a lead. */
export function leadAbove(id: string, recOf: (id: string) => Creators | undefined, isLiveLead: (id: string) => boolean): string | undefined {
  if (isLiveLead(id)) return undefined;
  const seen = new Set([id]);
  for (let p = creatorId(recOf(id)); p && !seen.has(p); p = creatorId(recOf(p))) {
    if (isLiveLead(p)) return p;
    seen.add(p);
  }
  return undefined;
}

/**
 * Whether a worker's request waits for its lead before the user sees it. Only ask_user questions do:
 * forms, plan approvals and permission requests need the user. A lead that has failed can't answer.
 */
export function holdsAsk(kind: string, lead: { closed: boolean; status: string } | undefined): boolean {
  return kind === "ask" && !!lead && !lead.closed && lead.status !== "failed";
}

/** How long until a held question goes to the user, counted from when it was first asked. */
export function releaseDelay(askedAt: number, now: number, holdMs = LEAD_HOLD_MS): number {
  return Math.max(0, askedAt + holdMs - now);
}

type Candidate = Creators & { id: string; effortId: string; closedAt?: string; automation?: string; remote?: unknown; unfiled?: boolean; fileTo?: string };

/**
 * The sessions a new lead takes on: open sessions in its effort that nothing open is running, so a person's own and
 * those whose creator has closed. One adopted by a lead that's gone counts again. One still filing itself may be on its way elsewhere, so it's left.
 */
export function adoptable<T extends Candidate>(sessions: T[], effortId: string, leadId: string, liveLead: (id: string) => boolean, exclude: string[] = []): T[] {
  const open = new Set(sessions.filter((s) => !s.closedAt).map((s) => s.id));
  return sessions.filter((s) => s.effortId === effortId && s.id !== leadId && !s.closedAt && !open.has(s.parentId ?? s.startedBy ?? "") && !s.automation && !s.remote && !s.unfiled && !s.fileTo
    && !exclude.includes(s.id) && (!s.adoptedBy || !liveLead(s.adoptedBy)));
}

/** What a lead is told about its role, in its session note. */
export function leadNote(effortName: string): string {
  return [
    `You're the lead of "${effortName}": the user's one conversation for this effort. Switchyard lists you under the effort's name, so don't call rename_session, and don't call file_session.`,
    "Do small and step-by-step work yourself. Hand anything that would keep you busy more than about a minute, or that can run alongside other work, to a worker: create_session, which nests it under you and has it report back to you. That keeps you free to reply to the user. Run the goal's independent steps in parallel, one worker each, not one at a time: Switchyard holds a start until there's memory for it.",
    "Workers' ask_user questions come to you first and the user doesn't see them yet. If the effort's goal, its decisions or the user's instructions settle one, answer it with answer_child_question and say in one line here what you answered and why. Otherwise ask the user yourself with ask_user, your pick marked \"(Recommended)\", and pass the answer on with answer_child_question. A question you leave goes to the user after 10 minutes.",
    `When a worker finishes, check its result, then paste its reply to the user word for word, tables and lists included, without shortening or rewording it. Link it on its name or "the worker", like [Fix offset settings gear](${sessionUrl("<id>")}), never a bare address, and add at most one line of your own. The note Switchyard sends you holds the whole reply; \`GET http://127.0.0.1:${PORT}/api/sessions/<id>/reply\` returns it too.`,
    "Once you've checked a worker's result and passed it on, and it has no open question, PR or follow-up left, close it with close_session in that same turn, adopted sessions included. A finished worker left open stays in the list as live work.",
    "Be ready to say what's running, what's done and what waits on the user. When the user raises something unrelated to this effort, start a top-level session for it as described above; it hands itself to the right lead.",
    "Keep the effort's goal, steps and decisions current with set_goal and record_decision: a later lead starts from them, not from this conversation. Once you've verified the goal's done-when, mark it met with set_goal in that same turn: until then the list shows this conversation as working even after you've finished.",
  ].join(" ");
}

/** What a worker is told, in its session note. */
export function workerNote(leadId: string): string {
  return `You work for this effort's lead (session ${leadId}), not straight for the user. Your ask_user questions and the reply each turn ends on go to the lead first; it answers what the effort's decisions settle and asks the user the rest.`;
}

/** The lead's first message lists the sessions it took on, so it can read and report on them. */
export function adoptedNote(adopted: { id: string; title: string }[]): string {
  if (!adopted.length) return "";
  return [
    "(Switchyard: you're the new lead of this effort, and these open sessions now work for you. Their questions and turn-end replies come to you first. Read one's state with `GET http://127.0.0.1:" + PORT + "/api/sessions/<id>/items`, and the whole reply its last turn ended on with `.../reply`. Close each one with close_session once its work is done and passed on.",
    ...adopted.map((a) => `- ${mdLink(a.title, a.id)} (id ${a.id})`),
    ")",
  ].join("\n");
}

/** What a lead hears when a worker asks something: answer it, or ask the user. */
export function leadAskNote(title: string, id: string, question: string, choices: string[] | undefined, canvases: { title: string; url?: string }[] = [], said: string[] = [], holdMs = LEAD_HOLD_MS): string {
  const listed = choices?.length ? ` Choices: ${choices.map((c) => JSON.stringify(c)).join(", ")}.` : "";
  const mins = Math.round(holdMs / 60_000);
  return `Your worker "${title}" (${id}) asks: ${question}${listed}${canvasesNote(canvases)}${saidNote(said)}\n\nThe user hasn't seen this. If the effort's goal, its decisions or the user's instructions settle it, answer with answer_child_question and say in one line what you answered and why. Otherwise ask the user with ask_user, your pick marked "(Recommended)", then pass the answer on. Unanswered, it goes to the user in ${mins} minute${mins === 1 ? "" : "s"}. ${linkTip(title, id)}`;
}

/**
 * Who a session works for once it moves into an effort: that effort's lead, if it has one and nothing
 * open is running the session; otherwise nobody, since a lead from the effort it left no longer fits.
 */
export function adopterAfterMove<T extends Candidate>(rec: T, sessions: T[], leadId: string | undefined, liveLead: (id: string) => boolean): string | undefined {
  if (!leadId) return undefined;
  const moved = { ...rec, adoptedBy: undefined, fileTo: undefined, unfiled: undefined };
  return adoptable(sessions.map((s) => (s.id === rec.id ? moved : s)), rec.effortId, leadId, liveLead).some((s) => s.id === rec.id) ? leadId : undefined;
}
