// Copilot cloud sessions: sessions that run in a GitHub-hosted sandbox instead of the local runtime.
// The local runtime reaches the sandbox over the Mission Control relay (its remoteHosts API, which
// speaks the Agent Host Protocol). RemoteSession stands in for the CopilotSession the hub drives,
// and turns the sandbox's events into the session events the transcript already reads, so a cloud
// session shows, asks and finishes like a local one.
//
// The SDK's own cloud option (createSession({ cloud })) needs a remote session manager that only
// the terminal UI sets up, so a headless runtime like Switchyard's can't use it.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { REMOTE_DIR, remoteHistory } from "./paths.ts";
import type { CopilotClient } from "./sdk.ts";

/** Where a cloud session runs, kept on its record so a restarted broker can find it again. */
export interface RemoteInfo {
  /** owner/name */
  repo: string;
  taskId?: string;
  /** The task's page on GitHub. */
  taskUrl?: string;
  environmentId?: string;
  sessionUri?: string;
  /** The runtime's connection to the sandbox, which outlives a broker restart until it's disposed. */
  hostId?: string;
  /** Closing the session deleted its sandbox, so it can't run again. */
  endedAt?: string;
}

/** A session event as the transcript reads it. Ephemeral ones (streaming text, status) aren't kept in the history. */
export interface RemoteEvent { id: string; type: string; timestamp: string; data: any; ephemeral?: boolean }

export interface RemoteHandlers {
  onEvent: (e: RemoteEvent) => void;
  onUserInput: (req: any, inv: { sessionId: string }) => Promise<{ answer: string; wasFreeform: boolean }>;
  onExitPlan: (req: any, inv: { sessionId: string }) => Promise<{ approved: boolean; selectedAction?: string; feedback?: string }>;
  onPermission: (req: any, inv: { sessionId: string }) => Promise<{ kind: string }>;
}

const INTEGRATION_ID = "copilot-developer-cli";
/** A new sandbox can take a couple of minutes to come up before the relay will connect to it. */
const CONNECT_TRIES = 90;
const CONNECT_EVERY_MS = 2000;
/** How long after subscribing the sandbox is taken to be replaying history rather than asking anew. */
const REPLAY_MS = 1500;

export const isRepo = (s: unknown): s is string => typeof s === "string" && /^[\w.-]+\/[\w.-]+$/.test(s);

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
/** A user message's id, the same whether Switchyard sent it or the sandbox replays it. */
const userId = (turnId: string | undefined, text: string) => `u-${turnId ?? "?"}-${hash(text)}`;

export interface TranslateState {
  /** Reasoning streamed so far, by reasoning id, until its message ends. */
  reasoning: Map<string, string>;
  /**
   * Messages and reasoning that have begun streaming. The first piece of each is kept in the
   * history, so a replay places it where it began rather than where the sandbox finished it.
   */
  started: Set<string>;
  /** task_complete calls in flight, by tool call id, with the summary each carries. */
  completing: Map<string, string | undefined>;
  model?: string;
  mode?: string;
}

export const translateState = (): TranslateState => ({ reasoning: new Map(), started: new Set(), completing: new Map() });

/**
 * The session events one sandbox event stands for. Ids come from the sandbox's own (turn, message
 * and tool call ids), so a replay of the history maps onto the events already shown.
 */
export function translate(s: TranslateState, ev: any, now = new Date().toISOString()): RemoteEvent[] {
  const e = (type: string, id: string, data: any, ephemeral = false): RemoteEvent => ({ id, type, timestamp: now, data, ...(ephemeral ? { ephemeral } : {}) });
  const reasoning = (): RemoteEvent[] => {
    const out = [...s.reasoning].map(([id, content]) => e("assistant.reasoning", `reasoning-${id}`, { reasoningId: id, content }));
    s.reasoning.clear();
    return out;
  };
  switch (ev?.kind) {
    case "userMessage":
      return [e("user.message", userId(ev.turnId, String(ev.content ?? "")), { content: String(ev.content ?? "") })];
    case "turnStart":
      return [e("assistant.turn_start", `turn-${ev.turnId}`, { turnId: ev.turnId })];
    case "messageDelta": {
      const first = !!ev.content && !s.started.has(`m-${ev.messageId}`);
      if (first) s.started.add(`m-${ev.messageId}`);
      return [e("assistant.message_delta", first ? `start-${ev.messageId}` : randomUUID(), { messageId: ev.messageId, deltaContent: String(ev.content ?? "") }, !first)];
    }
    case "reasoningDelta": {
      const id = String(ev.reasoningId ?? ev.messageId ?? ev.turnId);
      const text = (s.reasoning.get(id) ?? "") + String(ev.content ?? "");
      s.reasoning.set(id, text);
      const first = !!text && !s.started.has(`r-${id}`);
      if (first) s.started.add(`r-${id}`);
      return [e("assistant.reasoning", first ? `rstart-${id}` : randomUUID(), { reasoningId: id, content: text }, !first)];
    }
    case "messageFinal":
      return [...reasoning(), e("assistant.message", `msg-${ev.messageId}`, { messageId: ev.messageId, content: String(ev.content ?? "") })];
    case "toolRequested": {
      const r = ev.request ?? {};
      // The transcript shows a finished task's summary rather than the tool call that carries it.
      if (r.toolName === "task_complete") s.completing.set(r.toolCallId, typeof r.args?.summary === "string" ? r.args.summary : undefined);
      return [e("tool.execution_start", `tool-${r.toolCallId}`, { toolCallId: r.toolCallId, toolName: r.toolName, toolTitle: r.toolTitle, arguments: r.args ?? r.arguments })];
    }
    case "toolCompleted": {
      const r = ev.result ?? {};
      const ok = r.success !== false;
      const content = ok ? r.content ?? "" : r.errorMessage ?? r.content ?? "The tool call failed.";
      if (s.completing.has(r.toolCallId)) {
        const summary = s.completing.get(r.toolCallId) ?? String(content).replace(/^✓ Task completed:\s*/, "");
        s.completing.delete(r.toolCallId);
        if (ok && summary.trim()) return [e("session.task_complete", `tc-${r.toolCallId}`, { summary })];
      }
      return [e("tool.execution_complete", `done-${r.toolCallId}`, { toolCallId: r.toolCallId, success: ok, result: { content, detailedContent: r.detailedContent } })];
    }
    case "inputCompleted": {
      const requestId = ev.requestId ?? ev.request?.requestId;
      return requestId ? [e("user_input.completed", randomUUID(), { requestId }, true)] : [];
    }
    case "turnEnd":
      return [...reasoning(), e("assistant.turn_end", `end-${ev.turnId}`, { turnId: ev.turnId })];
    case "idle":
      return [...reasoning(), e("session.idle", `idle-${ev.turnId ?? now}`, { aborted: !!ev.aborted })];
    case "turnError":
    case "connectionFailure": {
      const message = ev.error?.message ?? ev.errorMessage ?? ev.message ?? (typeof ev.error === "string" ? ev.error : undefined) ?? "The cloud session failed.";
      return [e("session.error", `err-${ev.turnId ?? now}`, { message: String(message) })];
    }
    case "titleChanged":
      return ev.title ? [e("session.title_changed", `title-${hash(String(ev.title))}`, { title: ev.title })] : [];
    case "modeChanged":
      s.mode = ev.mode;
      return [e("session.mode_changed", randomUUID(), { newMode: ev.mode }, true)];
    case "usageReported":
      if (!ev.model || ev.model === s.model) return [];
      s.model = ev.model;
      return [e("session.model_change", `model-${ev.turnId}-${ev.model}`, { newModel: ev.model })];
    case "mcpServersChanged":
      return (ev.mcpServers ?? []).map((m: any) => e("session.mcp_server_status_changed", randomUUID(), { serverName: m.name, status: m.status }, true));
  }
  return [];
}

/**
 * Listens once per client for the relay's session events, which are addressed by the host
 * connection rather than by session.
 */
const byHost = new Map<string, RemoteSession>();
const listening = new WeakSet<object>();
function listen(client: CopilotClient): void {
  if (listening.has(client)) return;
  listening.add(client);
  (client as any).connection.onNotification("remoteHosts.sessionChanged", (p: any) => byHost.get(p?.hostId)?.handle(p.dispatch));
}

const unsupported = (what: string) => async () => { throw new Error(`${what} isn't available in a cloud session`); };

/**
 * The parts of a CopilotSession the hub uses, for a session running in a cloud sandbox. Calls that
 * mean nothing there (schedules, shells, reloading local setup) answer as if there's nothing to do.
 */
export class RemoteSession {
  readonly sessionId: string;
  readonly info: RemoteInfo;
  private readonly hostId: string;
  private readonly client: CopilotClient;
  private readonly handlers: RemoteHandlers;
  private readonly file: string;
  private readonly state = translateState();
  /** Ids of the events in the history, so a replay of what's already shown is skipped. */
  private readonly seen = new Set<string>();
  /** Questions and approvals passed to the hub, or settled, by request id. */
  private readonly asked = new Set<string>();
  private readonly settled = new Set<string>();
  private held: any[] = [];
  /** Tool calls that have finished, so a replayed approval request for one isn't asked again. */
  private readonly toolsDone = new Set<string>();
  /** Messages queued behind the running turn, shown once the turn they start begins. */
  private queued: string[] = [];
  private replaying = true;
  private activeTurn?: string;
  private servers: { name: string; status: string }[] = [];
  private snapshot?: () => void;

  constructor(client: CopilotClient, hostId: string, sessionId: string, info: RemoteInfo, handlers: RemoteHandlers) {
    this.client = client;
    this.hostId = hostId;
    this.sessionId = sessionId;
    this.info = { ...info, hostId };
    this.handlers = handlers;
    this.file = remoteHistory(sessionId);
    mkdirSync(REMOTE_DIR, { recursive: true });
    if (existsSync(this.file)) {
      for (const line of readFileSync(this.file, "utf8").split("\n")) {
        try { if (line) this.seen.add(JSON.parse(line).id); } catch {}
      }
    }
    listen(client);
    byHost.set(hostId, this);
  }

  private get ir(): any {
    return (this.client as any).internalRpc;
  }

  private cmd(command: Record<string, unknown>): Promise<any> {
    return relayed(this.client, this.hostId, () => this.ir.remoteHosts.command({ hostId: this.hostId, sessionUri: this.info.sessionUri, command }));
  }

  /** Subscribes to the session, which replays its history, and waits for the sandbox to say whether a turn is running. */
  async open(): Promise<void> {
    const snapshot = new Promise<void>((resolve) => { this.snapshot = resolve; });
    await relayed(this.client, this.hostId, () => this.ir.remoteHosts.subscribeSession({ hostId: this.hostId, sessionUri: this.info.sessionUri }));
    await Promise.race([snapshot, new Promise((r) => setTimeout(r, 5000))]);
    setTimeout(() => this.replayed(), REPLAY_MS).unref();
  }

  /** Questions the replay carried that are still open are asked now; ones it settled are dropped. */
  private replayed(): void {
    this.replaying = false;
    const held = this.held;
    this.held = [];
    for (const ev of held) this.request(ev);
  }

  handle(dispatch: any): void {
    for (const ev of dispatch?.events ?? []) {
      if (ev.kind === "turnStateSnapshot") {
        this.activeTurn = ev.activeTurnId ?? undefined;
        this.snapshot?.();
        continue;
      }
      if (ev.kind === "turnStart") {
        this.activeTurn = ev.turnId;
        const next = this.queued.shift();
        if (next !== undefined) this.showUser(ev.turnId, next);
      }
      if (ev.kind === "toolCompleted" && ev.result?.toolCallId) this.toolsDone.add(String(ev.result.toolCallId));
      if (ev.kind === "idle" && (!ev.turnId || ev.turnId === this.activeTurn)) this.activeTurn = undefined;
      if (ev.kind === "mcpServersChanged") this.servers = (ev.mcpServers ?? []).map((m: any) => ({ name: m.name, status: m.status }));
      if (ev.kind === "inputRequested" || ev.kind === "permissionRequested") { this.request(ev); continue; }
      if (ev.kind === "inputCompleted") this.settled.add(ev.requestId ?? ev.request?.requestId);
      for (const out of translate(this.state, ev)) this.deliver(out);
    }
  }

  private deliver(e: RemoteEvent): void {
    if (!e.ephemeral) {
      if (this.seen.has(e.id)) return;
      this.seen.add(e.id);
      appendFileSync(this.file, `${JSON.stringify(e)}\n`);
    }
    this.handlers.onEvent(e);
  }

  /** Passes a question or tool approval to the hub's handlers, once, and sends back the answer. */
  private request(ev: any): void {
    const r = ev.request ?? {};
    const key = String(r.requestId ?? r.toolCallId ?? "");
    if (!key || this.asked.has(key) || this.settled.has(key) || (r.toolCallId && this.toolsDone.has(String(r.toolCallId)))) return;
    if (this.replaying) { this.held.push(ev); return; }
    this.asked.add(key);
    this.answer(ev.kind, r).catch((e) => console.error(`switchyard: couldn't answer the cloud session ${this.sessionId}: ${e.message}`));
  }

  private async answer(kind: string, r: any): Promise<void> {
    const inv = { sessionId: this.sessionId };
    if (kind === "permissionRequested") {
      const result = await this.handlers.onPermission({ ...r, toolName: r.toolName ?? r.displayName ?? r.kind, args: r.args ?? r.parameters }, inv).catch(() => ({ kind: "reject" }));
      await this.cmd({ type: "confirmToolCall", turnId: r.turnId ?? this.activeTurn, toolCallId: r.toolCallId, approved: /^approve/.test(result.kind) });
    } else if (r.inputKind === "exitPlanMode") {
      const a = await this.handlers.onExitPlan({ requestId: r.requestId, summary: r.summary, planContent: r.planContent, actions: r.actions, recommendedAction: r.recommendedAction }, inv).catch(() => ({ approved: false }) as { approved: boolean; selectedAction?: string; feedback?: string });
      await this.cmd({ type: "completeExitPlanInput", requestId: r.requestId, approved: a.approved, selectedAction: a.selectedAction ?? null, feedback: a.feedback ?? null });
    } else {
      const base = { type: "completeUserInput", requestId: r.requestId, isText: !!r.isText, ...(r.questionId ? { questionId: r.questionId } : {}) };
      try {
        const a = await this.handlers.onUserInput({ requestId: r.requestId, question: r.question, choices: r.choices, allowFreeform: r.allowFreeform ?? true }, inv);
        await this.cmd({ ...base, answer: a.answer, wasFreeform: a.wasFreeform, dismissed: false });
      } catch {
        await this.cmd({ ...base, answer: "", wasFreeform: false, dismissed: true });
      }
    }
  }

  /** Starts a turn, or while one runs, steers it or queues the message after it. Returns the message's id. */
  async send(m: { prompt: string; mode?: "immediate" | "enqueue"; agentMode?: string; displayPrompt?: string; attachments?: unknown[] }): Promise<string> {
    if (m.attachments?.length) throw new Error("Images aren't supported in cloud sessions yet");
    if (m.agentMode) await this.setMode(m.agentMode).catch((e) => console.error(`switchyard: the cloud session didn't take ${m.agentMode} mode: ${e.message}`));
    // The display text is the user's own; the prompt may carry a Switchyard nudge meant for the local agent.
    const text = m.displayPrompt ?? m.prompt;
    if (this.activeTurn) {
      const id = randomUUID();
      const queued = m.mode === "enqueue";
      await this.cmd({ type: "setPendingMessage", kind: queued ? "queued" : "steering", id, text });
      // A queued message starts a turn of its own later, and the sandbox files it under that turn.
      if (queued) this.queued.push(text);
      else this.showUser(this.activeTurn, text, m.agentMode);
      return id;
    }
    const turnId = randomUUID();
    this.activeTurn = turnId;
    try {
      await this.cmd({ type: "startTurn", text, turnId });
    } catch (e) {
      this.activeTurn = undefined;
      throw e;
    }
    // The sandbox doesn't echo a turn's message to the client that started it.
    this.showUser(turnId, text, m.agentMode);
    return turnId;
  }

  private showUser(turnId: string, text: string, agentMode?: string): void {
    this.deliver({ id: userId(turnId, text), type: "user.message", timestamp: new Date().toISOString(), data: { content: text, ...(agentMode ? { agentMode } : {}) } });
  }

  private async setMode(mode: string): Promise<void> {
    if (mode === this.state.mode) return;
    await this.cmd({ type: "setMode", mode });
    this.state.mode = mode;
  }

  async abort(): Promise<void> {
    if (this.activeTurn) await this.cmd({ type: "cancelTurn", turnId: this.activeTurn });
  }

  async setModel(model: string): Promise<void> {
    await this.cmd({ type: "setModel", model: { id: model } });
  }

  async setSessionCreationHandler(): Promise<void> {}

  /** Lets go of the session; the sandbox keeps running, and resuming connects to it again. */
  async disconnect(): Promise<void> {
    byHost.delete(this.hostId);
    await this.ir.remoteHosts.unsubscribeSession({ hostId: this.hostId, sessionUri: this.info.sessionUri }).catch(() => {});
    await this.ir.remoteHosts.dispose({ hostId: this.hostId }).catch(() => {});
  }

  /** Deletes the session, its cloud task and its sandbox. */
  async end(): Promise<void> {
    byHost.delete(this.hostId);
    await this.ir.remoteHosts.deleteSession({ hostId: this.hostId, sessionUri: this.info.sessionUri }).catch(() => {});
    await this.ir.remoteHosts.dispose({ hostId: this.hostId }).catch(() => {});
    await endCloud(this.client, this.info);
  }

  readonly rpc = {
    queue: { pendingItems: async () => ({ items: [] }), removeAt: unsupported("Taking back a queued message") },
    schedule: { list: async () => ({ entries: [] }), stop: async () => ({}) },
    tasks: { list: async () => ({ tasks: [] }) },
    mode: { get: async () => this.state.mode, set: async ({ mode }: { mode: string }) => this.setMode(mode) },
    name: { set: async ({ name }: { name: string }) => this.cmd({ type: "setTitle", title: name }), setAuto: async () => ({ applied: false }) },
    metadata: { isProcessing: async () => ({ processing: !!this.activeTurn }), setWorkingDirectory: async () => ({}) },
    management: { configure: async () => ({}) },
    skills: { reload: async () => ({}) },
    instructions: { reload: async () => ({}) },
    commands: { list: async () => ({ commands: [] }), invoke: unsupported("Slash commands") },
    mcp: { list: async () => ({ servers: this.servers }), oauth: { login: unsupported("Signing in to an MCP server") } },
    canvas: { open: unsupported("Reopening a canvas") },
  };
}

/** Why GitHub refused a request, whose message can be the API's JSON error body. */
function why(r: any): string {
  const text = r?.message ?? r?.errorMessage ?? r?.reason;
  if (typeof text !== "string") return `HTTP ${r?.statusCode ?? "error"}`;
  try { return JSON.parse(text).message ?? text; } catch { return text; }
}

/** How long a call waits for a dropped relay connection to come back. */
const RECONNECT_MS = 90_000;

/**
 * Runs a call over the relay. The relay drops its connection now and then and reconnects by
 * itself within seconds, and a call made meanwhile fails with "not connected"; that one waits for
 * the connection to come back and goes once more.
 */
export async function relayed<T>(client: CopilotClient, hostId: string, call: () => Promise<T>, waitMs = RECONNECT_MS): Promise<T> {
  try {
    return await call();
  } catch (e: any) {
    if (!/not connected/i.test(String(e?.message))) throw e;
    const ir = (client as any).internalRpc;
    const until = Date.now() + waitMs;
    let asked = false;
    for (;;) {
      const status = await ir.remoteHosts.getState({ hostId }).then((r: any) => r?.state?.status, () => undefined);
      if (status === "connected") break;
      if (Date.now() > until) throw e;
      // A connection that gave up rather than retrying is asked to try again, once.
      if (!asked && (status === "idle" || status === "disconnected" || status === "failed")) {
        asked = true;
        await ir.remoteHosts.reconnect({ hostId }).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return call();
  }
}

/** Connects the runtime to a sandbox, retrying while it starts up. Returns the connection's id. */
async function connect(client: CopilotClient, environmentId: string): Promise<string> {
  const ir = (client as any).internalRpc;
  const hostId = randomUUID();
  await ir.remoteHosts.create({ hostId, transport: { kind: "missionControl", baseUrl: "https://api.github.com", environmentId } });
  try {
    for (let i = 0; ; i++) {
      try {
        await ir.remoteHosts.connect({ hostId });
        break;
      } catch (e) {
        if (i >= CONNECT_TRIES) throw e;
        await new Promise((r) => setTimeout(r, CONNECT_EVERY_MS));
      }
    }
    await ir.remoteHosts.authenticateResources({ hostId });
    return hostId;
  } catch (e) {
    await ir.remoteHosts.dispose({ hostId }).catch(() => {});
    throw e;
  }
}

/**
 * Starts a cloud task on the repository, connects to its sandbox and opens a session there.
 * `onInfo` hears where it runs as soon as the task exists, so a failure later can still clean up.
 */
export async function startCloud(client: CopilotClient, o: { sessionId: string; repo: string; model?: string; handlers: RemoteHandlers; onInfo: (info: RemoteInfo) => void }): Promise<RemoteSession> {
  const ir = (client as any).internalRpc;
  const { authInfo } = await client.rpc.account.getCurrentAuth();
  if (!authInfo) throw new Error("Copilot isn't signed in");
  const [owner, name] = o.repo.split("/");
  const created = await ir.cloudTasks.create({ authInfo, integrationId: INTEGRATION_ID, repositoryOwner: owner, repositoryName: name });
  if (!created?.ok) throw new Error(`GitHub didn't start a cloud task on ${o.repo}: ${why(created)}`);
  const task = JSON.parse(created.responseJson);
  const info: RemoteInfo = { repo: o.repo, taskId: task.id, taskUrl: task.html_url, environmentId: task.sessions?.[0]?.environment_id };
  o.onInfo(info);
  try {
    if (!info.environmentId) throw new Error("the cloud task came back without a sandbox");
    const hostId = await connect(client, info.environmentId);
    info.hostId = hostId;
    const { uri } = await relayed<{ uri: string }>(client, hostId, () => ir.remoteHosts.createSession({ hostId, options: { ...(o.model ? { model: { id: o.model } } : {}), project: { cloneUrl: `https://github.com/${o.repo}.git` } } }));
    info.sessionUri = uri;
    o.onInfo(info);
    const session = new RemoteSession(client, hostId, o.sessionId, info, o.handlers);
    await session.open();
    return session;
  } catch (e) {
    await endCloud(client, info).catch((err) => console.error(`switchyard: couldn't delete the cloud task ${info.taskId}: ${err.message}`));
    throw e;
  }
}

/** Connects to the sandbox of a cloud session started earlier and picks the session up again. */
export async function resumeCloud(client: CopilotClient, sessionId: string, info: RemoteInfo, handlers: RemoteHandlers): Promise<RemoteSession> {
  if (info.endedAt) throw new Error("this cloud session was closed, which deleted its sandbox; start a new one");
  if (!info.environmentId || !info.sessionUri) throw new Error("this cloud session never started");
  // A broker that restarted left its connection open in the runtime; a new one replaces it.
  if (info.hostId) await (client as any).internalRpc.remoteHosts.dispose({ hostId: info.hostId }).catch(() => {});
  const hostId = await connect(client, info.environmentId);
  const session = new RemoteSession(client, hostId, sessionId, info, handlers);
  try {
    await session.open();
  } catch (e) {
    await session.disconnect();
    throw e;
  }
  return session;
}

/**
 * Whether GitHub has a cloud task, or undefined if it couldn't say. Tasks are looked up as the
 * integration that starts them for Copilot CLI and its SDK, which is what prints their links.
 */
export async function cloudTaskExists(client: CopilotClient, taskId: string): Promise<boolean | undefined> {
  const { authInfo } = await client.rpc.account.getCurrentAuth().catch(() => ({ authInfo: undefined }));
  if (!authInfo) return undefined;
  const r = await (client as any).internalRpc.cloudTasks.get({ authInfo, integrationId: INTEGRATION_ID, taskId }).catch(() => undefined);
  // 422 is GitHub's answer for an id that can't name a task, such as one cut short in some output.
  return r?.ok ? true : r?.statusCode === 404 || r?.statusCode === 422 ? false : undefined;
}

/** Deletes a cloud session's task and sandbox, as far as they got. Throws if the task is still there. */
export async function endCloud(client: CopilotClient, info: RemoteInfo): Promise<void> {
  const ir = (client as any).internalRpc;
  if (info.hostId) await ir.remoteHosts.dispose({ hostId: info.hostId }).catch(() => {});
  // Deleting the task stops its sandbox; deleting the environment as well is only a best effort.
  if (info.environmentId) await (client.rpc as any).environments.delete({ environmentId: info.environmentId }).catch(() => {});
  if (!info.taskId) return;
  const { authInfo } = await client.rpc.account.getCurrentAuth();
  if (!authInfo) throw new Error("Copilot isn't signed in, so the cloud task couldn't be deleted");
  const r = await ir.cloudTasks.delete({ authInfo, integrationId: INTEGRATION_ID, taskId: info.taskId });
  if (!r?.ok && r?.statusCode !== 404) throw new Error(`GitHub didn't delete the cloud task: ${why(r)}`);
}
