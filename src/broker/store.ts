// Durable state: efforts, the sessions switchyard owns, and the windows it has seen.
// Conversations themselves live in Copilot's own session store; this only maps them to efforts.
import type { PrWatch } from "./github.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EFFORTS_DIR, remoteHistory, SESSION_STATE_DIR, STATE_DIR } from "./paths.ts";
import type { RemoteInfo } from "./remote.ts";
import type { CloudTask } from "./cloud.ts";
import { DEFAULT_QUIET_HOURS, type QuietHours } from "./quiet-hours.ts";
import { Decisions, type Decision, type Goal, type GoalStatus, type GoalStep } from "./goals.ts";

export interface Effort {
  id: string;
  name: string;
  dir: string;
  /** URLs linked to the effort, in any number: issues and PRs, and docs and threads like Slack or Notebook. */
  links: string[];
  /** What's known about a linked doc or thread, by its URL. */
  linkNotes?: Record<string, LinkNote>;
  scratch?: boolean;
  /** PR URL to the "Merge when ready" session driving it to merged. */
  merging?: Record<string, string>;
  /** What the effort is for; see goals.ts. */
  goal?: Goal;
  /** A long-lived area with many topics: no goal, and each session sees only its own thread's decisions. See goals.ts. */
  area?: boolean;
  /** For a goal effort, the area it was filed under, so the sidebar shows it there. */
  under?: string;
  /** For an area, the topic its conversations carry (see migrate.ts): its area-wide decisions reach every conversation tagged with it. */
  topic?: string;
  /** The effort's lead: the one conversation the user types to for it. See leads.ts. */
  leadId?: string;
  createdAt: string;
  archivedAt?: string;
}

export interface LinkNote {
  /** A name for it, from the user or a session that read it. */
  title?: string;
  /** The session it was shared in. */
  sessionId?: string;
  at: string;
}

export interface SessionRecord {
  id: string;
  effortId: string;
  /** Session that created this one through session management. */
  parentId?: string;
  /** The folder it works in, when that isn't its effort's (a worker started in a worktree, say). */
  cwd?: string;
  title?: string;
  /** The user named it, so Copilot's generated titles don't replace the name. */
  named?: boolean;
  /** When the idle check last asked whether its name still fits, and how many user messages it had then. */
  nameCheckedAt?: string;
  nameCheckedUsers?: number;
  /** The name it got when forked from another session (the parent's plus "(fork)"). While it keeps this name, each message asks the agent to rename it for where the fork went. */
  forkName?: string;
  /** A name for Switchyard's list only, never given to the agent, such as a run's PR title, which anyone can write. */
  display?: string;
  /** The session that started it through the sessions API, so the list can nest it under its creator. */
  startedBy?: string;
  /** The Switchyard window the user started it from. */
  startedIn?: string;
  /** The lead that took this session on when it started, so it reports to the lead. Removing it undoes that. */
  adoptedBy?: string;
  /**
   * When its latest run of turns started live, while its creator hasn't heard how it ended. Kept on
   * disk so a turn that ends across a broker restart still reports.
   */
  reportSince?: string;
  /**
   * Reports from sessions this one started, held while its own turn runs, each with the question it
   * passes on as a relay key, if any. Kept on disk so a broker restart doesn't drop them.
   */
  heldReports?: { message: string; relay?: string }[];
  /** The first message of a session waiting for memory to start, kept on disk until it's sent; its pictures are kept by queued.ts. */
  queuedStart?: { prompt: string; agentMode?: string; pictures?: boolean };
  /** When the user last had it on screen. */
  viewedAt?: string;
  /** Model, reasoning effort and context tier chosen for this session, applied on every resume. */
  model?: string;
  effort?: string;
  context?: string;
  createdAt: string;
  lastActiveAt: string;
  /** When the user last sent it a message or answered it, as against an automation or another session. */
  userAt?: string;
  /** The user parked it, so a Switchyard restart leaves it parked even if it has scheduled prompts. Cleared when it resumes. */
  parkedByHand?: boolean;
  /** Closed: parked and out of the session list. Nothing is deleted; a new message reopens it. */
  closedAt?: string;
  /** The user reopened it after it was closed, so the automations sweep leaves it open. */
  reopenedByHand?: boolean;
  /** When it last heard its effort's goal and decisions, so its next message carries what changed since. */
  effortSeenAt?: string;
  /** Copilot's PR watcher Merge when ready started on it, as last read; it's started again if a resume loses it. */
  prWatch?: PrWatch;
  /** A new session the user started, which still has to file itself under the effort it belongs to (see filingNote). */
  unfiled?: boolean;
  /** Where it filed itself, by effort id, or "close" when it handed its task to another session; done when its turn ends. */
  fileTo?: string;
  /** A top-level conversation's topic (see topics.ts). */
  topic?: string;
  /** New conversations that handed their first message to this one, so the user can undo each. `reopened` when this one had been closed. */
  routed?: { from: string; at: string; reopened?: boolean }[];
  /** The effort it was moved out of, by name, until its next message tells it so. */
  movedFrom?: string;
  /** The automation that started it, by id. */
  automation?: string;
  /** Lines Switchyard added to its transcript itself, which its history doesn't hold. */
  notices?: { id: string; ts: string; text: string }[];
  /** The PRs, space-separated, whose worktrees Switchyard last cleaned up once they were all done. */
  tidiedFor?: string;
  /** Whether Switchyard wakes it when background work finishes after it stopped; unset means only automation runs do. */
  wake?: boolean;
  /** A quiet session (a sub-session or automation run) finished something the user hasn't opened it to see. */
  unread?: boolean;
  /** The user kept this conversation once its work was done, so it stays in the list rather than folding into Done. */
  kept?: boolean;
  /** Copilot cloud tasks its tools started, oldest first. */
  cloud?: CloudTask[];
  /** The session itself runs in a Copilot cloud sandbox, not in the local runtime. */
  remote?: RemoteInfo;
  /** Open in the runtime when last seen, so a broker that restarts attaches to it again instead of leaving it parked. */
  attached?: boolean;
  /**
   * Attached in a runtime being retired in a handover, named by its host's PID, where it stays until
   * it's idle. `true` is from a broker that only had one such runtime.
   */
  onOldRuntime?: number | boolean;
}

export interface WindowRecord {
  /** "main", or a pop-out's name (see src/ui/links.ts). */
  id: string;
  lastSeenAt: string;
  /** Its AeroSpace window id and workspace when it last reported in; a pop-out reopens on that workspace. */
  aerospaceId?: string;
  workspace?: string;
}

/** Settings that belong to the broker rather than a window. */
export interface Settings {
  /** Keep the Mac from idle-sleeping while sessions work. */
  keepAwake: boolean;
  /** Check back on a Claude session every few minutes while it waits on its own background work, so its prompt cache stays warm. */
  checkBack: boolean;
  /** When Sketchybar shows nothing waiting, except from a conversation the user is talking to. */
  quietHours: QuietHours;
  /** Hold starting and resuming sessions while memory is tight (see resources.ts). */
  memoryGate: boolean;
  /** Remove a conversation's worktrees once all its PRs are merged or closed (see cleanup.ts). */
  cleanUpWorktrees: boolean;
  /** Start a conversation over with a fresh context window once its context gets heavy (see fresh.ts). */
  freshContext: boolean;
  /** Pull new commits into Switchyard's clone hourly, which then restarts onto them (see updates.ts). */
  pullUpdates: boolean;
  /** Let the Copilot runtime show its desktop notifications; read when a runtime starts. */
  notifications: boolean;
}

/** Defaults for a new install. */
const DEFAULT_SETTINGS: Settings = { keepAwake: true, checkBack: false, quietHours: { ...DEFAULT_QUIET_HOURS, on: false }, memoryGate: true, cleanUpWorktrees: false, freshContext: true, pullUpdates: false, notifications: false };

/** What an install from before SETTINGS_VERSION 2 had for settings it never changed, so it keeps them. */
const EARLIER_DEFAULTS: Partial<Settings> = { checkBack: true, cleanUpWorktrees: true, pullUpdates: true };
const SETTINGS_VERSION = 2;

/** A Page pinned above the list as a landing spot, kept current by the session that opened it. */
export interface AddOn {
  id: string;
  sessionId: string;
  instanceId: string;
  /** Shown instead of the page's own title. */
  title?: string;
  /** One emoji or a letter or two for its button. */
  icon?: string;
  /** How many things on it wait for the user, for its badge. */
  count?: number;
  pinnedAt: string;
}

export interface StateFile {
  efforts: Effort[];
  sessions: SessionRecord[];
  windows: WindowRecord[];
  settings?: Partial<Settings>;
  /** Which defaults the stored settings were written under (see withEarlierDefaults). */
  settingsVersion?: number;
  addons?: AddOn[];
  /** The move to topics, once `switchyard migrate` has made it, and the backup folder that can undo it (see migrate.ts). */
  topicsMigration?: { at: string; backup: string };
}

const FILE = join(STATE_DIR, "state.json");
export const SCRATCH_ID = "scratch";

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "untitled";
}

/**
 * Drops sessions whose history is gone, as session-prune leaves them: they can't resume or show it. A new session has no folder until its first message, so recent ones stay.
 */
export function withoutPruned(sessions: SessionRecord[], exists: (id: string) => boolean, now = Date.now()): SessionRecord[] {
  const recent = now - 7 * 86_400_000;
  return sessions.filter((s) => exists(s.id) || Date.parse(s.lastActiveAt) > recent);
}

/** An older install's stored settings, with the defaults it ran on filled in where the defaults have since changed. */
export function withEarlierDefaults(stored: Partial<Settings>): Partial<Settings> {
  const filled: Partial<Settings> = { ...EARLIER_DEFAULTS, ...stored };
  return { ...filled, quietHours: { ...DEFAULT_QUIET_HOURS, ...stored.quietHours } };
}

export class Store {
  private state: StateFile = { efforts: [], sessions: [], windows: [] };
  readonly decisions = new Decisions();
  private saveTimer?: NodeJS.Timeout;

  constructor() {
    mkdirSync(STATE_DIR, { recursive: true });
    const existed = existsSync(FILE);
    if (existed) this.state = { ...this.state, ...JSON.parse(readFileSync(FILE, "utf8")) };
    if ((this.state.settingsVersion ?? 1) < SETTINGS_VERSION) {
      if (existed) this.state.settings = withEarlierDefaults(this.state.settings ?? {});
      this.state.settingsVersion = SETTINGS_VERSION;
      this.save();
    }
    this.ensureScratch();
    this.dropWorkspaceHomes();
    this.adoptEffortFolders();
    const kept = withoutPruned(this.state.sessions, (id) => existsSync(join(SESSION_STATE_DIR, id)) || existsSync(remoteHistory(id)));
    if (kept.length !== this.state.sessions.length) {
      this.state.sessions = kept;
      this.save();
    }
  }

  efforts(): Effort[] {
    return this.state.efforts.filter((e) => !e.archivedAt);
  }

  effort(id: string): Effort | undefined {
    return this.state.efforts.find((e) => e.id === id);
  }

  createEffort(name: string | undefined): Effort {
    const base = slugify(name?.trim() || "untitled");
    let id = base;
    for (let n = 2; this.effort(id) || existsSync(join(EFFORTS_DIR, id)); n++) id = `${base}-${n}`;
    const effort: Effort = {
      id, name: name?.trim() || id, dir: join(EFFORTS_DIR, id), links: [],
      createdAt: new Date().toISOString(),
    };
    mkdirSync(effort.dir, { recursive: true });
    this.state.efforts.push(effort);
    this.save();
    return effort;
  }

  updateEffort(id: string, patch: Partial<Pick<Effort, "name" | "links" | "archivedAt" | "merging" | "area" | "under" | "leadId">>): Effort {
    const effort = this.effort(id);
    if (!effort) throw new Error(`no effort ${id}`);
    Object.assign(effort, patch);
    if (patch.links && effort.linkNotes) effort.linkNotes = Object.fromEntries(Object.entries(effort.linkNotes).filter(([url]) => patch.links!.includes(url)));
    this.save();
    return effort;
  }

  /** Links a URL to the effort, or renames one already linked. Returns whether anything changed. */
  keepLink(id: string, url: string, note: { title?: string; sessionId?: string } = {}): boolean {
    const effort = this.effort(id);
    if (!effort) throw new Error(`no effort ${id}`);
    const title = note.title?.trim();
    const had = effort.links.includes(url);
    const before = effort.linkNotes?.[url];
    if (had && (!title || title === before?.title)) return false;
    if (!had) effort.links = [...effort.links, url];
    effort.linkNotes = {
      ...effort.linkNotes,
      [url]: { ...before, ...(title ? { title } : {}), ...(!before && note.sessionId ? { sessionId: note.sessionId } : {}), at: before?.at ?? new Date().toISOString() },
    };
    this.save();
    return true;
  }

  /**
   * Sets or changes an effort's goal, and records the change as a decision. Fields left out keep
   * their value; a goal with no text yet needs some.
   */
  setGoal(id: string, patch: { text?: string; doneWhen?: string; status?: GoalStatus; steps?: GoalStep[] }, by: { by: "user" | "agent"; sessionId?: string; why?: string }): { effort: Effort; decision?: Decision; changed: boolean } {
    const effort = this.effort(id);
    if (!effort) throw new Error(`no effort ${id}`);
    const before = effort.goal;
    const text = patch.text?.trim() || before?.text;
    if (!text) throw new Error("A goal needs some text");
    const doneWhen = patch.doneWhen === undefined ? before?.doneWhen : patch.doneWhen.trim() || undefined;
    const status = patch.status ?? before?.status ?? "active";
    const steps = patch.steps === undefined ? before?.steps : patch.steps.filter((x) => x.text.trim()).map((x) => ({ text: x.text.trim(), done: !!x.done }));
    const sameSteps = JSON.stringify(steps ?? []) === JSON.stringify(before?.steps ?? []);
    if (before && before.text === text && before.doneWhen === doneWhen && before.status === status && sameSteps) return { effort, changed: false };
    effort.goal = { text, ...(doneWhen ? { doneWhen } : {}), ...(steps?.length ? { steps } : {}), status, updatedAt: new Date().toISOString(), ...(by.sessionId ? { sessionId: by.sessionId } : {}) };
    this.save();
    // Checking off or rewording steps is progress on the goal, not a decision about it.
    if (before && before.text === text && before.doneWhen === doneWhen && before.status === status) return { effort, changed: true };
    const summary = !before ? `Set the goal: ${text}`
      : before.text !== text ? `Changed the goal to: ${text}`
      : before.status !== status ? (status === "met" ? "Marked the goal met" : status === "dropped" ? "Dropped the goal" : "Reopened the goal")
      : `Changed what done means: ${doneWhen ?? "(nothing)"}`;
    const decision = this.decisions.add({ effortId: id, kind: "goal", text: summary, ...(by.why?.trim() ? { why: by.why.trim() } : {}), ...(before ? { before } : {}), ...(by.sessionId ? { sessionId: by.sessionId } : {}), by: by.by });
    return { effort, decision, changed: true };
  }

  sessions(): SessionRecord[] {
    return this.state.sessions;
  }

  session(id: string): SessionRecord | undefined {
    return this.state.sessions.find((s) => s.id === id);
  }

  addSession(rec: Omit<SessionRecord, "createdAt" | "lastActiveAt">): SessionRecord {
    const now = new Date().toISOString();
    const existing = this.session(rec.id);
    if (existing) return existing;
    const full = { ...rec, createdAt: now, lastActiveAt: now };
    this.state.sessions.push(full);
    this.save();
    return full;
  }

  updateSession(id: string, patch: Partial<SessionRecord>): void {
    const rec = this.session(id);
    if (!rec) return;
    Object.assign(rec, patch);
    this.save();
  }

  windows(): WindowRecord[] {
    return this.state.windows;
  }

  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.state.settings, quietHours: { ...DEFAULT_SETTINGS.quietHours, ...this.state.settings?.quietHours } };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    this.state.settings = { ...this.state.settings, ...patch };
    this.save();
    return this.settings();
  }

  addons(): AddOn[] {
    return this.state.addons ?? [];
  }

  /** Pins a page, or updates its pin if it's already pinned. */
  /** `taken` are ids already used elsewhere, by add-on folders. */
  pin(sessionId: string, instanceId: string, patch: Pick<AddOn, "title" | "icon" | "count">, name: string, taken: string[] = []): AddOn {
    const list = (this.state.addons ??= []);
    let a = list.find((x) => x.sessionId === sessionId && x.instanceId === instanceId);
    if (!a) {
      const base = slugify(name);
      let id = base;
      for (let n = 2; list.some((x) => x.id === id) || taken.includes(id); n++) id = `${base}-${n}`;
      a = { id, sessionId, instanceId, pinnedAt: new Date().toISOString() };
      list.push(a);
    }
    Object.assign(a, patch);
    this.save();
    return a;
  }

  updateAddOn(id: string, patch: Pick<AddOn, "title" | "icon" | "count">): AddOn | undefined {
    const a = this.addons().find((x) => x.id === id);
    if (!a) return undefined;
    Object.assign(a, patch);
    this.save();
    return a;
  }

  unpin(id: string): boolean {
    const list = this.addons();
    const at = list.findIndex((x) => x.id === id);
    if (at < 0) return false;
    list.splice(at, 1);
    this.save();
    return true;
  }

  touchWindow(id: string): void {
    const now = new Date().toISOString();
    const w = this.state.windows.find((x) => x.id === id);
    if (w) w.lastSeenAt = now;
    else this.state.windows.push({ id, lastSeenAt: now });
    this.save();
  }

  /** Records where a window is, after it reported in. */
  placeWindow(id: string, aerospaceId: string, workspace: string): void {
    const w = this.state.windows.find((x) => x.id === id);
    if (w) Object.assign(w, { aerospaceId, workspace });
    else this.state.windows.push({ id, lastSeenAt: new Date().toISOString(), aerospaceId, workspace });
    this.save();
  }

  /** Follows windows that AeroSpace moved to another workspace, given each window id's workspace. */
  followWindows(workspaces: Map<string, string>): boolean {
    let moved = false;
    for (const w of this.state.windows) {
      const ws = w.aerospaceId ? workspaces.get(w.aerospaceId) : undefined;
      if (ws && ws !== w.workspace) { w.workspace = ws; moved = true; }
    }
    if (moved) this.save();
    return moved;
  }

  // Windows used to be named after their AeroSpace workspace and efforts to live in one, so efforts
  // lose their homes and only windows with a name are remembered.
  private dropWorkspaceHomes(): void {
    const homed = this.state.efforts.filter((e) => "homeWindow" in e);
    for (const e of homed) delete (e as { homeWindow?: string }).homeWindow;
    const kept = this.state.windows.filter((w) => /^(main|all|(effort|session|addon|topic)-.+)$/.test(w.id));
    if (!homed.length && kept.length === this.state.windows.length) return;
    this.state.windows = kept;
    this.save();
  }

  private ensureScratch(): void {
    const scratch = this.effort(SCRATCH_ID);
    if (scratch) return;
    const dir = join(EFFORTS_DIR, SCRATCH_ID);
    mkdirSync(dir, { recursive: true });
    this.state.efforts.unshift({ id: SCRATCH_ID, name: "Scratch", dir, links: [], scratch: true, createdAt: new Date().toISOString() });
    this.save();
  }

  // Efforts made with the `effort` command live in the same folder, so pick them up.
  private adoptEffortFolders(): void {
    if (!existsSync(EFFORTS_DIR)) return;
    for (const name of readdirSync(EFFORTS_DIR)) {
      const dir = join(EFFORTS_DIR, name);
      if (this.effort(name) || name.startsWith(".")) continue;
      // A symlink whose target is gone has no stats; skip it rather than fail to start.
      let st;
      try { st = statSync(dir); } catch { continue; }
      if (!st.isDirectory()) continue;
      this.state.efforts.push({ id: name, name, dir, links: [], createdAt: st.birthtime.toISOString() });
    }
    this.save();
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 200);
  }

  flush(): void {
    clearTimeout(this.saveTimer);
    const tmp = `${FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, FILE);
  }
}
