// Turns Copilot session events into transcript rows and session status. The same reducer runs on
// live events and on a replay of the session's events.jsonl, so parked sessions read the same.
import { createHash } from "node:crypto";
import { CHECK_BACK_PREFIX } from "./warm.ts";
import { FRESH_PREFIX, type ContextUse } from "./fresh.ts";

export type Status = "parked" | "starting" | "idle" | "running" | "waiting" | "failed" | "recovering";

export interface Item {
  kind: "user" | "answer" | "assistant" | "reasoning" | "tool" | "subagent" | "notice" | "peer" | "shell";
  id: string;
  ts: string;
  text?: string;
  name?: string;
  detail?: string;
  status?: "running" | "ok" | "error";
  streaming?: boolean;
  url?: string;
  /** Replaced by a later copy, so the transcript hides it. */
  superseded?: boolean;
  /** How many images the message carried; fetch each from GET sessions/:id/image. */
  images?: number;
  /** For a sub-agent row: the id its own events carry, to open its transcript. */
  agentId?: string;
  /** For an answer row: the whole question and the choices it offered, to read again later. */
  question?: string;
  choices?: string[];
  /** For a canvas row: the canvas instance it shows when clicked. */
  canvas?: string;
  /** For a shell row: the command's exit code, once it has one. */
  exitCode?: number;
  /** For a user row: the id of the /every or /after schedule that sent it, rather than you. */
  scheduled?: number;
  /** For a notice: the context window started fresh here, so what's above it is no longer in the agent's context. */
  fresh?: boolean;
}

export interface Transcript {
  items: Item[];
  byId: Map<string, Item>;
  status: Status;
  intent?: string;
  title?: string;
  /** Sub-agents still running, by the tool call that started each; kept apart from the rows, which get evicted. */
  subagents: Set<string>;
  /** Questions the agent asked with ask_user and you haven't answered yet, by tool call. */
  asks: Map<string, { question: string; choices?: string[] }>;
  mcp: Record<string, string>;
  /** Canvases open in this session, by instance id. */
  canvases: Record<string, { title: string; url?: string; status?: string; extensionId?: string; canvasId?: string; closed?: boolean }>;
  firstPrompt?: string;
  /** Model, reasoning effort and context tier the session reports it is using. */
  model?: string;
  effort?: string;
  context?: string;
  /** The agent mode of the user's last message, or of a switch the runtime reported since. */
  mode?: string;
  /** Images attached to your messages, by item id. Their bytes stay on disk until one is asked for. */
  images: Map<string, ImageRef[]>;
  /** Each sub-agent's own transcript, by agent id. */
  agents: Map<string, Transcript>;
  /** The tool call that started each sub-agent, and its name, by agent id, so a later turn finds its row. */
  agentCalls: Map<string, { call: string; name?: string; detail?: string; usedTools?: boolean }>;
  /**
   * The main agent has ended its turn while sub-agents it started in the background keep going. The
   * runtime sends no session.idle until they finish, so the status alone would say it's working.
   */
  mainDone?: boolean;
  /** The main agent is inside a model turn: past its turn_start and not yet at its turn_end. */
  turnLive?: boolean;
  /** An autopilot request paused between its turns: its idle came, but the runtime hasn't stopped it. */
  autopilotPaused?: boolean;
  /** The runtime stopped the autopilot request, so the next idle ends it whatever its mode. */
  autopilotStopped?: boolean;
  /**
   * A user message started a request that hasn't finished. The runtime only stops an autopilot
   * request it has, so a turn without one (woken by a peer message) ends at its first idle.
   */
  requestOpen?: boolean;
  /** Narration the latest message showed as its reply, to keep out of the reasoning row that follows it. */
  narrated?: string[];
  /** sql tool calls still running, by tool call. The main agent keeps its todos through them. */
  sqlCalls?: Set<string>;
  /** Canvas actions still running, by tool call: the canvas each changes, and the title it sets. */
  canvasCalls?: Map<string, { instanceId: string; title?: string }>;
  /** The row naming each canvas opened or changed since your last message, so updates share one row. */
  canvasRows?: Map<string, string>;
  /** The latest context window use the runtime reported; it isn't saved, so a replay starts without it. */
  contextUse?: ContextUse;
  /** Compactions since the context window last started fresh. */
  compactions?: number;
  /** The reason an agentStop hook last blocked with. The runtime sends it back as a user message. */
  stopReason?: string;
}

/**
 * Where to find one of a message's images in the session's log: on the message itself, or on the
 * session.binary_asset event named by `assetId` (the SHA-256 of its bytes) that the runtime writes
 * in its place.
 */
export interface ImageRef { mimeType: string; name?: string; assetId?: string }

/** A message's images that can be shown, in the order GET sessions/:id/image numbers them. */
export function messageImages(d: any): any[] {
  return (d?.attachments ?? []).filter((a: any) => a?.type === "blob" && /^image\//.test(a.mimeType ?? "") && (typeof a.data === "string" || a.assetId));
}

const assetIdOf = (a: any): string | undefined =>
  a.assetId ?? (typeof a.data === "string" ? `sha256:${createHash("sha256").update(Buffer.from(a.data, "base64")).digest("hex")}` : undefined);

export const MAX_ITEMS = 600;

/** How the message Switchyard sends to wake a session for finished background work starts. */
export const WAKE_PREFIX = "Background work finished: ";

/** The finished command's description, from the runtime's background_completion_deferred notice. */
export function finishedWork(notice: string): string {
  return notice.replace(/\s+after Autopilot stopped\.[\s\S]*$/, "").trim() || "background work";
}

/** The wake message for the runtime's background_completion_deferred notice. */
export function wakeMessage(notice: string): string {
  return `${WAKE_PREFIX}${finishedWork(notice)}. Pick up where you left off: read its result and finish the task.`;
}

/** The wake message for a background sub-agent that ended its turn while its session was idle. */
export function subagentWakeMessage(name: string | undefined, agentId: string | undefined): string {
  const who = `the sub-agent${name ? ` "${name}"` : ""}${agentId ? ` (agent_id ${agentId})` : ""}`;
  return `${WAKE_PREFIX}${who} ended its turn after yours did. Read its result with read_agent and finish the task.`;
}

/** Whether another wake fits: at most `max` in the hour before `now`. */
export function wakeAllowed(times: number[], now: number, max = 3): boolean {
  return times.filter((t) => now - t < 3_600_000).length < max;
}

/**
 * Whether a session's name is still just its first message: the runtime names a new session after
 * it, cut short with an ellipsis, so the name and the first prompt are prefixes of each other.
 */
export function namedAfterFirstPrompt(name: string | undefined, firstPrompt: string | undefined): boolean {
  const norm = (s: string) => withoutImageMarkers(s).replace(/(…|\.\.\.)$/, "").replace(/\s+/g, " ").trim();
  if (!name || !firstPrompt) return false;
  const a = norm(name), b = norm(firstPrompt);
  return !!a && !!b && (a.startsWith(b) || b.startsWith(a));
}

/** The message with the `[image: name]` markers the composer leaves for pasted images taken out. */
export function withoutImageMarkers(s: string): string {
  return s.replace(/\[image: [^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * The prompt to send the agent with a reminder, which the timeline doesn't show, to name the
 * session: on the first message unless it already has a name of its own, and on later ones while
 * it still carries its first-message name or, for a fork, the name it was forked with. Keeping a
 * settled name current as the conversation drifts is the idle check's job (`namingText`), which
 * adds nothing to the conversation. Undefined when no reminder is due.
 */
export function withRenameNudge(prompt: string, o: { first: boolean; userNamed?: boolean; name?: string; firstPrompt?: string; forkName?: string }): string | undefined {
  if (o.userNamed || !prompt.trim()) return undefined;
  if (o.forkName && o.name === o.forkName) {
    return `${prompt}\n\n(Switchyard note, not shown to the user: this session was forked and still carries its parent's name ("${o.forkName}"). Call rename_session in this turn with a short name for what this fork is doing.)`;
  }
  if (o.first) {
    if (o.name && !namedAfterFirstPrompt(o.name, prompt)) return undefined;
    return `${prompt}\n\n(Switchyard note, not shown to the user: the list names this conversation after this message. Call rename_session in this turn with a short name for the task.)`;
  }
  if (!namedAfterFirstPrompt(o.name, o.firstPrompt)) return undefined;
  return `${prompt}\n\n(Switchyard note, not shown to the user: this session is still named after the user's first message. Call rename_session now with a short name for the task.)`;
}

/** How often the idle check may rename a session, and how many new messages of the user's it needs first. */
export const NAME_CHECK_AFTER_MS = 30 * 60_000;
export const NAME_CHECK_AFTER_MESSAGES = 3;
const NAMING_MESSAGES = 5;
export const NOTE = /\n*\(Switchyard note, not shown to the user:[\s\S]*$/;

export function userMessages(items: Item[]): Item[] {
  return items.filter((i) => i.kind === "user" && !i.superseded && !!i.text?.trim());
}

/** Whether an idle session the user didn't name is due a check that its name still fits. */
export function dueForNameCheck(o: { named?: boolean; now: number; checkedAt?: string; usersNow: number; usersAtCheck?: number }): boolean {
  if (o.named || o.usersNow - (o.usersAtCheck ?? 0) < NAME_CHECK_AFTER_MESSAGES) return false;
  return !o.checkedAt || o.now - Date.parse(o.checkedAt) >= NAME_CHECK_AFTER_MS;
}

/**
 * What the idle check gives Copilot's naming model (the one the CLI names a new session with, from
 * the first message alone): the user's latest messages, without Switchyard's hidden notes. Not the
 * current name: given one, the model hands it straight back, even a wrong one. `nameDiffers` keeps
 * a rewording from replacing it. Empty when there's nothing to go on.
 */
export function namingText(items: Item[]): string {
  const said = userMessages(items).slice(-NAMING_MESSAGES).map((i) => withoutImageMarkers(i.text!.replace(NOTE, "")).slice(0, 500)).filter(Boolean);
  if (!said.length) return "";
  return `The user's latest messages, oldest first:\n\n${said.join("\n\n")}`;
}

const STOP = new Set(["the", "and", "for", "with", "from", "into", "about", "new", "fix", "add", "set", "how", "why", "what", "its", "his", "her", "our", "your", "session"]);

/** Whether a suggested name is about something else, not the current name reworded. */
export function nameDiffers(current: string, next: string): boolean {
  const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w)));
  const a = words(current), b = words(next);
  if (!b.size) return false;
  if (!a.size) return true;
  let shared = 0;
  for (const w of b) if (a.has(w)) shared++;
  return shared / Math.min(a.size, b.size) < 0.5;
}

/**
 * A session name the runtime accepts. It refuses one with double quotes or control characters,
 * leading or trailing whitespace, or over 100 characters, and fails the whole create or rename.
 * Double quotes become typographic ones. Undefined when nothing is left.
 */
export function sessionName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/(^|[\s([{])"/g, "$1\u201c")
    .replace(/"/g, "\u201d")
    .trim();
  return [...cleaned].slice(0, 100).join("").trim() || undefined;
}

/**
 * History doesn't keep session.idle or session.autopilot_stopped, so a transcript read back from it
 * still has its last request open. Call this once the runtime says the session isn't working.
 */
export function requestEnded(t: Transcript): void {
  t.autopilotPaused = t.autopilotStopped = t.requestOpen = undefined;
}

/** The sub-agents still working, named even when their rows have scrolled out. */
export function runningAgents(t: Transcript): { name: string; detail?: string; agentId?: string }[] {
  const byCall = new Map([...t.agentCalls].map(([agentId, c]) => [c.call, { agentId, ...c }]));
  return [...t.subagents].map((call) => {
    const row = t.byId.get(`sa-${call}`);
    const started = byCall.get(call);
    const name = row?.name ?? started?.name ?? "a sub-agent";
    const detail = row?.detail ?? started?.detail;
    const agentId = row?.agentId ?? started?.agentId;
    return { name, ...(detail ? { detail } : {}), ...(agentId ? { agentId } : {}) };
  });
}

/**
 * What a running session waits on once the main agent's turn is over: its sub-agents still working
 * and the attached shell commands it started (`shells`). Undefined while a model turn is live, when
 * the session isn't running at all, or when nothing is left running, as in a gap between turns.
 */
export function waitingOn(t: Transcript, shells: string[]): { agents: number; shells: string[] } | undefined {
  if (t.status !== "running" || !t.mainDone || (!t.subagents.size && !shells.length)) return undefined;
  return { agents: t.subagents.size, shells };
}

export function emptyTranscript(status: Status = "parked"): Transcript {
  return { items: [], byId: new Map(), status, subagents: new Set(), asks: new Map(), mcp: {}, canvases: {}, images: new Map(), agents: new Map(), agentCalls: new Map() };
}

interface Ev { type: string; id?: string; timestamp?: string; agentId?: string; ephemeral?: boolean; data?: any }

export interface Change {
  items: Item[];
  summary: boolean;
  /** Set when the session moves to a state that might need the user. */
  attention?: "done" | "failed";
  /** Rows that changed in a sub-agent's transcript. */
  agent?: { id: string; items: Item[] };
  /** A sql call of this transcript's agent finished, so its todos may have changed. */
  todos?: boolean;
}

/** A question's opening line as plain text, for one-line summaries. */
const firstLine = (s: string) => s.trim().split("\n")[0].replace(/^(#+|>)\s*/, "").replaceAll("**", "").trim();

const clip = (s: unknown, n: number) => {
  const str = typeof s === "string" ? s : s == null ? "" : JSON.stringify(s);
  return str.length > n ? `${str.slice(0, n)}…` : str;
};

function argSummary(name: string, args: any): string {
  if (!args || typeof args !== "object") return clip(args, 300);
  if (typeof args.question === "string") return clip(firstLine(args.question), 300);
  for (const key of ["command", "path", "pattern", "query", "url", "description", "prompt"]) {
    if (typeof args[key] === "string") return clip(args[key], 300);
  }
  return clip(args, 300);
}

// The runtime already keeps only the last lines of a long output, so a shell row keeps the end too.
const SHELL_OUTPUT_CHARS = 8000;
const tail = (s: string) => (s.length > SHELL_OUTPUT_CHARS ? `…${s.slice(-SHELL_OUTPUT_CHARS)}` : s);

/** A model call that failed because this Mac couldn't connect, rather than one the API refused. */
export const unreachable = (message: string) =>
  /Failed to get response from the AI model|api\.githubcopilot\.com/i.test(message) && /ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|fetch failed/i.test(message);
export const UNREACHABLE_NOTE = "This Mac can't reach the Copilot API, so the model can't answer. A message starting with ! runs a shell command here without the model, like !curl -sI https://api.githubcopilot.com or !tailscale status.";

function resultText(data: any): string {
  const r = data?.result ?? data?.error;
  if (typeof r === "string") return clip(r, 4000);
  if (r && typeof r === "object") return clip(r.content ?? r.detailedContent ?? r.message ?? r, 4000);
  return "";
}

/**
 * A row for a hook that changed what happened: it failed, refused a tool call, or blocked a step.
 * Hooks that ran cleanly stay out of the transcript.
 */
export function hookNote(d: any): { text: string; error?: boolean } | undefined {
  const hook = `${d?.hookType ?? "A"} hook`;
  const why = (s: unknown) => (typeof s === "string" && s.trim() ? `: ${clip(s.trim(), 400)}` : "");
  if (d?.success === false) return { text: `${hook} failed${why(d.error?.message)}`, error: true };
  const out = d?.output;
  if (out?.permissionDecision === "deny") return { text: `${hook} refused the tool call${why(out.permissionDecisionReason)}` };
  // The runtime reports a refusal from a command hook as { <toolCallId>: "Denied by <type> hook: <reason>" }.
  const denied = out && typeof out === "object" ? Object.values(out).find((v): v is string => typeof v === "string" && /^Denied by \w+ hook/.test(v)) : undefined;
  if (denied) return { text: `${hook} refused the tool call${why(denied.replace(/^Denied by \w+ hook:?/, ""))}` };
  if (out?.decision === "block") return { text: `${hook} ${d.hookType === "agentStop" ? "kept the agent going" : "blocked this step"}${why(out.reason)}` };
  return undefined;
}

/**
 * Text a Claude model wrote for the user that came back as a "narration" reasoning block instead of
 * as content. The runtime files it under reasoningText and leaves the message's content empty, so
 * without this it would only show folded into a reasoning row. Only the block's signature, a
 * protobuf that names the block type near its start, tells narration from thinking.
 */
export function narration(d: any): string[] {
  const blocks = d?.reasoningBlocks?.blocks;
  if (!Array.isArray(blocks)) return [];
  return blocks
    .filter((b: any) => typeof b?.thinking === "string" && b.thinking.trim() && typeof b.signature === "string" && Buffer.from(b.signature.slice(0, 64), "base64").includes("narration"))
    .map((b: any) => b.thinking.trim());
}

/** Reasoning with the given narration taken out. */
function withoutNarration(text: string, said: string[] = []): string {
  return said.reduce((rest, s) => rest.replace(s, ""), text).trim();
}

export function apply(t: Transcript, e: Ev): Change {
  const ch: Change = { items: [], summary: false };
  const ts = e.timestamp ?? new Date().toISOString();
  const upsert = (item: Item) => {
    const prev = t.byId.get(item.id);
    if (prev) Object.assign(prev, item);
    else {
      t.items.push(item);
      t.byId.set(item.id, item);
      if (t.items.length > MAX_ITEMS) {
        const old = t.items.shift()!;
        t.byId.delete(old.id);
        t.images.delete(old.id);
        // A sub-agent still running keeps its transcript; its completion brings the row back.
        if (old.agentId && !t.subagents.has(old.id.replace(/^sa-/, ""))) t.agents.delete(old.agentId);
      }
    }
    ch.items.push(prev ?? item);
  };
  const setStatus = (s: Status) => {
    if (t.status !== s) { t.status = s; ch.summary = true; }
  };
  const d = e.data ?? {};
  // An agent can change a canvas the user has hidden or moved behind another, so each change gets a
  // row naming it that brings it to the front. Changes since the user's last message share one row,
  // and a canvas opened since then already has its "Canvas opened" row.
  const canvasChanged = (instanceId: string, title?: string) => {
    const c = t.canvases[instanceId];
    if (!c) return;
    if (title && c.title !== title) { c.title = title; ch.summary = true; }
    const rows = (t.canvasRows ??= new Map());
    const was = rows.get(instanceId);
    if (was === `canvas-${instanceId}` && t.byId.has(was)) return;
    const id = was && t.byId.has(was) ? was : `canvas-upd-${e.id ?? ts}`;
    rows.set(instanceId, id);
    upsert({ kind: "notice", id, ts, name: c.title, canvas: instanceId, text: "Canvas updated" });
  };

  const agentEnded = (call: string, agentId: string | undefined, failed: boolean, error?: string, name?: string) => {
    t.subagents.delete(call);
    const sub = agentId ? t.agents.get(agentId) : undefined;
    if (sub) sub.status = failed ? "failed" : "idle";
    // The sub-agent's last reply is its report; show it under its row so the result is visible even
    // when the main agent never relays it.
    const report = [...(sub?.items ?? [])].reverse().find((i) => i.kind === "assistant" && i.text?.trim())?.text;
    upsert({ kind: "subagent", id: `sa-${call}`, ts, status: failed ? "error" : "ok", text: error ? clip(error, 400) : report ? clip(report, 1500) : undefined, ...(name ? { name } : {}), ...(agentId ? { agentId } : {}) });
    ch.summary = true;
  };

  // A sub-agent's own steps go to its transcript, not the main one; its lifecycle row links to it.
  if (e.agentId && !e.type.startsWith("subagent.")) {
    // subagent.completed only ends a sub-agent's first turn. A message sent with write_agent starts
    // another, which ends at the first turn_end whose reply asked for no tools. The parent's agent_idle
    // notification says so too, but doesn't always come.
    const started = t.agentCalls.get(e.agentId);
    if (started && e.type === "user.message" && !t.subagents.has(started.call)) {
      t.subagents.add(started.call);
      upsert({ kind: "subagent", id: `sa-${started.call}`, ts, status: "running", text: undefined, agentId: e.agentId, ...(started.name ? { name: started.name } : {}) });
      ch.summary = true;
    }
    if (started && e.type === "assistant.message") started.usedTools = !!d.toolRequests?.length;
    if (started && e.type === "assistant.turn_end" && started.usedTools === false && t.subagents.has(started.call)) agentEnded(started.call, e.agentId, false, undefined, started.name);
    let sub = t.agents.get(e.agentId);
    if (!sub) t.agents.set(e.agentId, (sub = emptyTranscript("running")));
    const subCh = apply(sub, { ...e, agentId: undefined });
    if (subCh.items.length) ch.agent = { id: e.agentId, items: subCh.items };
    return ch;
  }
  const mainDone = (done: boolean) => {
    if (t.mainDone === done) return;
    t.mainDone = done;
    if (t.subagents.size) ch.summary = true;
  };
  const finish = () => {
    requestEnded(t);
    t.turnLive = false;
    mainDone(false);
    if (t.status === "running") ch.attention = "done";
    if (t.status !== "waiting") setStatus("idle");
    for (const item of t.items) if (item.streaming) { item.streaming = false; ch.items.push(item); }
  };

  switch (e.type) {
    case "session.start":
    case "session.resume":
    case "session.model_change": {
      const model = d.newModel ?? d.selectedModel;
      if (model) t.model = model;
      if (d.reasoningEffort !== undefined) t.effort = d.reasoningEffort || undefined;
      if (d.contextTier !== undefined) t.context = d.contextTier || undefined;
      ch.summary = true;
      break;
    }
    case "session.mode_changed":
      if (d.newMode) t.mode = d.newMode;
      break;
    case "user.message":
    {
      t.autopilotPaused = undefined;
      t.canvasRows?.clear();
      if (d.agentMode) t.mode = d.agentMode;
      if (d.source !== "autopilot" && !d.isAutopilotContinuation) t.requestOpen = true;
      const blobs = (d.attachments ?? []).filter((a: any) => a?.type === "blob" && /^image\//.test(a.mimeType ?? ""));
      if (d.source === "system" && String(d.content ?? "").startsWith(WAKE_PREFIX)) {
        upsert({ kind: "notice", id: e.id ?? `wake-${ts}`, ts, text: `Switchyard woke the agent: ${clip(d.content, 400)}` });
        break;
      }
      if (d.source === "system" && String(d.content ?? "").startsWith(FRESH_PREFIX)) {
        upsert({ kind: "notice", id: e.id ?? `fresh-ask-${ts}`, ts, text: "Switchyard asked for a handover, to start the context over" });
        break;
      }
      if (d.source === "system" && String(d.content ?? "").startsWith(CHECK_BACK_PREFIX)) {
        upsert({ kind: "notice", id: e.id ?? `check-${ts}`, ts, text: "Switchyard checked back to keep the prompt cache warm while background work runs." });
        break;
      }
      if (d.source === "system" || d.isAutopilotContinuation || (!String(d.content ?? "").trim() && !blobs.length)) break;
      // A stop hook's block reason, already shown as the hook's notice, isn't something you typed.
      if (t.stopReason !== undefined && d.content === t.stopReason) {
        t.stopReason = undefined;
        break;
      }
      t.firstPrompt ??= clip(withoutImageMarkers(String(d.content ?? "")) || "Image", 120);
      const id = e.id ?? `u-${ts}`;
      const shown = messageImages(d);
      if (shown.length) t.images.set(id, shown.map((a: any) => ({ mimeType: a.mimeType, assetId: assetIdOf(a), ...(a.displayName ? { name: a.displayName } : {}) })));
      const missing = blobs.length - shown.length;
      const note = missing ? `\n\n*${missing} image${missing > 1 ? "s" : ""} attached*` : "";
      const scheduled = /^schedule-(\d+)$/.exec(d.source ?? "");
      const said = scheduled ? String(d.content ?? "").replace(/^\[Scheduled prompt #\d+\]\s*/, "") : d.content ?? "";
      upsert({ kind: "user", id, ts, text: `${said}${note}`.trim(), ...(shown.length ? { images: shown.length } : {}), ...(scheduled ? { scheduled: Number(scheduled[1]) } : {}) });
      setStatus("running");
      mainDone(false);
      ch.summary = true;
      break;
    }
    case "assistant.turn_start":
      if (t.status !== "waiting") setStatus("running");
      t.autopilotPaused = undefined;
      t.turnLive = true;
      mainDone(false);
      break;
    case "assistant.turn_end":
      t.turnLive = false;
      mainDone(true);
      break;
    case "assistant.intent":
      t.intent = clip(d.intent, 100);
      ch.summary = true;
      break;
    case "assistant.message_delta": {
      const prev = t.byId.get(d.messageId);
      upsert({ kind: "assistant", id: d.messageId, ts, text: (prev?.text ?? "") + (d.deltaContent ?? ""), streaming: true });
      break;
    }
    case "assistant.message": {
      const said = d.content ? [] : narration(d);
      t.narrated = said;
      const text = d.content || said.join("\n\n");
      if (!text && !t.byId.has(d.messageId)) break;
      upsert({ kind: "assistant", id: d.messageId ?? e.id, ts, text, streaming: false });
      break;
    }
    // The runtime sends a message's reasoning after the message itself.
    case "assistant.reasoning": {
      const text = withoutNarration(d.content ?? "", t.narrated);
      if (text) upsert({ kind: "reasoning", id: d.reasoningId ?? e.id, ts, text });
      break;
    }
    case "tool.execution_start":
      if (d.toolName === "report_intent" || d.toolName === "task_complete") break;
      if (d.toolName === "sql") (t.sqlCalls ??= new Set()).add(d.toolCallId);
      if (d.toolName === "ask_user" && typeof d.arguments?.question === "string") {
        const choices = Array.isArray(d.arguments.choices) ? d.arguments.choices.slice(0, 20).map((c: unknown) => clip(c, 300)) : [];
        t.asks.set(d.toolCallId, { question: d.arguments.question, ...(choices.length ? { choices } : {}) });
      }
      // Reading a canvas (get_input, get_choice) changes nothing, so only other actions count.
      if (d.toolName === "invoke_canvas_action" && typeof d.arguments?.instanceId === "string" && !/^get_/.test(String(d.arguments.actionName ?? ""))) {
        const title = d.arguments.input?.title;
        (t.canvasCalls ??= new Map()).set(d.toolCallId, { instanceId: d.arguments.instanceId, ...(typeof title === "string" && title.trim() ? { title: clip(title, 120) } : {}) });
      }
      upsert({ kind: "tool", id: d.toolCallId, ts, name: d.toolTitle || d.mcpToolName || d.toolName, detail: argSummary(d.toolName, d.arguments), status: "running" });
      break;
    // A command the user ran with ! (the CLI's shell mode): no tool.execution_start, and no model call.
    case "tool.user_requested":
      upsert({ kind: "shell", id: d.toolCallId, ts, detail: String(d.arguments?.command ?? ""), status: "running" });
      break;
    // A tool reporting progress (like computer_use's inner run) shows its latest steps while it runs.
    case "tool.execution_progress": {
      const item = t.byId.get(d.toolCallId);
      if (item?.kind !== "tool" || item.status !== "running" || typeof d.progressMessage !== "string") break;
      const lines = [...(item.text ? item.text.split("\n") : []), clip(d.progressMessage, 300)].slice(-20);
      upsert({ ...item, text: lines.join("\n") });
      break;
    }
    case "tool.execution_complete": {
      if (t.sqlCalls?.delete(d.toolCallId)) ch.todos = true;
      // A call keeps its first result. Reattaching to a long session can make the runtime add an
      // "interrupted" result to calls that finished hours before, which would hide what they printed.
      const done = t.byId.get(d.toolCallId)?.status;
      if (done && done !== "running") break;
      if (d.isUserRequested && t.byId.get(d.toolCallId)?.kind === "shell") {
        const out = d.result?.content ?? d.error?.message ?? "";
        const code = d.shellExecution?.exitCode;
        upsert({ kind: "shell", id: d.toolCallId, ts: t.byId.get(d.toolCallId)!.ts, status: d.success ? "ok" : "error", text: tail(typeof out === "string" ? out : JSON.stringify(out)), ...(typeof code === "number" ? { exitCode: code } : {}) });
        break;
      }
      const ask = t.asks.get(d.toolCallId);
      t.asks.delete(d.toolCallId);
      const call = t.canvasCalls?.get(d.toolCallId);
      t.canvasCalls?.delete(d.toolCallId);
      if (call && d.success) canvasChanged(call.instanceId, call.title);
      if (!t.byId.has(d.toolCallId)) break;
      upsert({ kind: "tool", id: d.toolCallId, ts: t.byId.get(d.toolCallId)!.ts, status: d.success ? "ok" : "error", text: resultText(d) });
      // The runtime's own user_input events aren't saved, so a replay learns the answer from here.
      const answer = ask && d.success ? d.toolTelemetry?.restrictedProperties?.answer ?? /^User (?:selected|responded): ([\s\S]+)/.exec(d.result?.content ?? "")?.[1] : undefined;
      if (typeof answer === "string" && answer.trim()) upsert({ kind: "answer", id: `answer-${d.toolCallId}`, ts, text: answer, detail: clip(firstLine(ask!.question), 200), question: clip(ask!.question.trim(), 8000), ...(ask!.choices ? { choices: ask!.choices } : {}) });
      break;
    }
    case "subagent.started":
      upsert({ kind: "subagent", id: `sa-${d.toolCallId}`, ts, name: d.agentDisplayName || d.agentName, detail: d.agentDescription, status: "running", ...(e.agentId ? { agentId: e.agentId } : {}) });
      t.subagents.add(d.toolCallId);
      if (e.agentId) t.agentCalls.set(e.agentId, { call: d.toolCallId, name: d.agentDisplayName || d.agentName, detail: d.agentDescription });
      ch.summary = true;
      break;
    case "subagent.completed":
    case "subagent.failed":
      agentEnded(d.toolCallId, e.agentId, e.type === "subagent.failed", d.error, d.agentDisplayName || d.agentName);
      break;
    case "system.notification": {
      const idle = d.kind?.type === "agent_idle" ? t.agentCalls.get(d.kind.agentId) : undefined;
      if (idle && t.subagents.has(idle.call)) agentEnded(idle.call, d.kind.agentId, false, undefined, idle.name);
      // Messages from other sessions (send_session_message) arrive as notifications.
      const peer = d.kind?.metadata?.peerMessage;
      if (!peer) break;
      const body = String(d.content ?? "").split("\n").filter((l) => l.startsWith("> ")).map((l) => l.slice(2)).join("\n");
      upsert({ kind: "peer", id: e.id ?? `peer-${ts}`, ts, name: peer.senderSessionId, text: body || d.content });
      break;
    }
    case "session.task_complete": {
      const text = String(d.summary ?? d.content ?? "Task complete.");
      // A summary that repeats the reply would show it twice. Hide the earlier copy instead of this
      // one, so the reply ends the turn rather than the reasoning that came between them. Agents
      // often retype the reply with different blank lines or a sentence reworded.
      const last = [...t.items].reverse().find((i) => i.kind === "assistant" || i.kind === "user");
      if (last?.kind === "assistant" && nearlySame(last.text ?? "", text)) upsert({ ...last, superseded: true });
      upsert({ kind: "assistant", id: e.id ?? `tc-${ts}`, ts, text });
      break;
    }
    // In autopilot the runtime goes idle between the turns of one request, marking those idles with
    // the mode; the request ends with autopilot_stopped, before or after its last idle.
    case "session.idle":
      if (d.mode === "autopilot" && !d.aborted && !t.autopilotStopped && t.requestOpen) { t.autopilotPaused = true; t.turnLive = false; break; }
      finish();
      break;
    case "session.autopilot_stopped":
      t.requestOpen = undefined;
      if (t.autopilotPaused) finish();
      else t.autopilotStopped = true;
      break;
    case "session.error": {
      const text = clip(d.message ?? d.error ?? d, 1000);
      upsert({ kind: "notice", id: e.id ?? `err-${ts}`, ts, status: "error", text: unreachable(text) ? `${text} ${UNREACHABLE_NOTE}` : text });
      t.turnLive = false;
      setStatus("failed");
      ch.attention = "failed";
      break;
    }
    case "session.title_changed":
      t.title = d.title;
      ch.summary = true;
      break;
    case "hook.end": {
      if (d.hookType === "agentStop" && d.output?.decision === "block" && typeof d.output.reason === "string") t.stopReason = d.output.reason;
      const note = hookNote(d);
      if (note) upsert({ kind: "notice", id: e.id ?? `hook-${d.hookInvocationId}`, ts, text: note.text, ...(note.error ? { status: "error" as const } : {}) });
      break;
    }
    // Background work that finished after an autopilot request ended; the runtime holds its result
    // for the next message rather than starting a turn.
    case "session.info":
      if (d.infoType === "background_completion_deferred") upsert({ kind: "notice", id: e.id ?? `bg-${ts}`, ts, text: clip(`Finished after the turn ended: ${finishedWork(d.message ?? "")}`, 400) });
      break;
    case "session.compaction_complete":
      if (d.success) t.compactions = (t.compactions ?? 0) + 1;
      upsert({ kind: "notice", id: e.id ?? `cmp-${ts}`, ts, text: "Context compacted." });
      break;
    case "session.usage_info":
      t.contextUse = { current: d.currentTokens, limit: d.tokenLimit, conversation: d.conversationTokens };
      break;
    case "session.context_cleared":
      t.compactions = 0;
      upsert({ kind: "notice", id: e.id ?? `fresh-${ts}`, ts, fresh: true, text: "Continued with a fresh context" });
      break;
    case "session.mcp_server_status_changed":
      t.mcp[d.serverName] = d.status;
      ch.summary = true;
      break;
    // "recorded" is the only one saved to disk, so it's what a replay after a restart sees. It has no
    // URL; the live "opened" event that follows a resume supplies one.
    case "session.canvas.recorded":
      t.canvases[d.instanceId] = { ...t.canvases[d.instanceId], title: d.title ?? d.canvasId, extensionId: d.extensionId, canvasId: d.canvasId };
      if (!t.byId.has(`canvas-${d.instanceId}`)) upsert({ kind: "notice", id: `canvas-${d.instanceId}`, ts, name: d.title ?? d.canvasId, canvas: d.instanceId, text: "Canvas opened" });
      (t.canvasRows ??= new Map()).set(d.instanceId, `canvas-${d.instanceId}`);
      ch.summary = true;
      break;
    case "session.canvas.opened": {
      // A resume sends "opened" again for every canvas. One whose row already aged out of the
      // transcript would otherwise come back as a new row at the bottom.
      const known = !!t.canvases[d.instanceId];
      t.canvases[d.instanceId] = { title: d.title ?? d.canvasId, url: d.url, status: d.status, extensionId: d.extensionId, canvasId: d.canvasId };
      if (!known || t.byId.has(`canvas-${d.instanceId}`)) upsert({ kind: "notice", id: `canvas-${d.instanceId}`, ts, name: d.title ?? d.canvasId, url: d.url, canvas: d.instanceId, text: "Canvas opened" });
      if (!known) (t.canvasRows ??= new Map()).set(d.instanceId, `canvas-${d.instanceId}`);
      ch.summary = true;
      break;
    }
    // A closed canvas stays listed, so it can be reopened; only providers that can reopen it show it.
    case "session.canvas.closed":
    case "session.canvas.removed":
      if (t.canvases[d.instanceId]) t.canvases[d.instanceId] = { ...t.canvases[d.instanceId], url: undefined, closed: true };
      ch.summary = true;
      break;
  }
  return ch;
}

/** Puts a notice the broker made itself in time order, or updates it if it's there already. */
export function addNotice(t: Transcript, n: { id: string; ts: string; text: string }): Item {
  const prev = t.byId.get(n.id);
  if (prev) return Object.assign(prev, n);
  const item: Item = { kind: "notice", ...n };
  const at = t.items.findIndex((i) => i.ts > n.ts);
  t.items.splice(at < 0 ? t.items.length : at, 0, item);
  t.byId.set(n.id, item);
  return item;
}

/** Whether two texts say the same thing: at least 85% of their word pairs are shared, ignoring spacing and case. */
export function nearlySame(a: string, b: string): boolean {
  const pairs = (x: string) => {
    const w = x.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
    return new Set(w.slice(1).map((v, i) => `${w[i]} ${v}`).concat(w.length === 1 ? w : []));
  };
  const x = pairs(a), y = pairs(b);
  if (!x.size || !y.size) return a.trim() === b.trim();
  let both = 0;
  for (const p of x) if (y.has(p)) both++;
  return both / Math.max(x.size, y.size) >= 0.85;
}
