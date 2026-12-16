// Manages every session switchyard owns, in the Copilot runtime that the runtime host keeps (see
// host.ts). One runtime hosts all sessions; a session holds memory (its MCP servers) only while
// live, so idle ones are parked and resumed from disk on demand. The runtime outlives the broker,
// so after a broker restart the sessions it kept open are attached again, mid-turn or not.
import { randomUUID } from "node:crypto";
import { dropPictures, keepPictures, keptPictures } from "./queued.ts";
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { CLI_PKG, COPILOT_BIN, COPILOT_HOME, COPILOT_SETTINGS, EFFORTS_DIR, HOME, PORT, remoteHistory, ROOT, SESSION_STATE_DIR, SRC, STATE_DIR } from "./paths.ts";
import { cloudTaskExists, endCloud, resumeCloud, startCloud, type RemoteHandlers, type RemoteSession } from "./remote.ts";
import { handoverBlocker, newestCli, QUESTION_MOVE_MS, reaskMessage } from "./updates.ts";
import { createdPrs, describe, nextStep, prPulses, prSteps, refs, sharedDocs, watching, watchNote, WATCH_INSTRUCTIONS, type PrWatch } from "./github.ts";
import { effortLinks, MadeIndex, madeBy, madeCounts, search as searchMade, type Conv, type Made } from "./made.ts";
import { busy, conversation, type Part } from "./conversation.ts";
import { lookupPr, tidy, tidyNote } from "./cleanup.ts";
import { topOf } from "../next/list.ts";
import { cloudAllStopped, cloudChecked, cloudShellsEnded, cloudTaskId, cloudTaskUrls, cloudToCheck, cloudToolDone, noteCloudTasks, type CloudTask } from "./cloud.ts";
import { ExternalScanner, type External } from "./external.ts";
import { ReplayCache, readImage, replay } from "./replay.ts";
import type { Metrics } from "./metrics.ts";
import { alive, descendants, detachedUnder, ownRoots, ownTree, processTable, queuedView, type ResourceMonitor } from "./resources.ts";
import { connectHost, connectOldHosts, startNextHost, stopHost, type HostInfo } from "./host.ts";
import { acrossRecovery, runtimeGone } from "./recovery.ts";
import { defineTool, sdk, type CopilotClient, type CopilotSession } from "./sdk.ts";
import type { AddOnFolders, FolderAddOn } from "./addons.ts";
import { SCRATCH_ID, type AddOn, type Effort, type SessionRecord, type Store } from "./store.ts";
import { Choices, pickAnswer } from "./choices.ts";
import { agentAnswer, childAskNote, relayEndedNote, childDoneNote, descendsFrom, mdLink, saysWaiting, userSaid, whichAsk } from "./children.ts";
import { Pages } from "./page.ts";
import { installed, search, type Installed } from "./customize.ts";
import { fromQueue, withoutLanded, type Delivery, type Outgoing, type Sent } from "./outbox.ts";
import { catchUpCommands, lastScheduleRunsIn, missedSchedules, openSchedulesIn, recreateCommand, scheduleLabel, scheduleView, type ScheduleEntry } from "./schedules.ts";
import { heldSchedules, questionsTitle, lastReply, AskedTimes, NEXT_STEP_NOTE, autoAnswerText, questionFallback, type Fallback } from "./questions.ts";
import { parseEvery, watchView, Watches, type Watch } from "./watches.ts";
import { userIdleMs } from "./awake.ts";
import { SetupWatcher, type SetupPart } from "./setup.ts";
import { NO_TODOS, readTodosRetrying, type Todos } from "./todos.ts";
import { DEFAULT_EFFORT } from "./automations.ts";
import { matchTopic, TOPIC_NUDGE, topicNote, topicOf, topics } from "./topics.ts";
import { adoptable, adoptedNote, adopterAfterMove, creatorId, holdsAsk, leadAbove, leadAskNote, leadNote, LEAD_HOLD_MS, releaseDelay, workerNote } from "./leads.ts";
import { FRESH_PREFIX, freshDue, freshRequest, freshSeed, heavy } from "./fresh.ts";
import { changesNote, decisionFromAnswer, decisionsFor, effortNote, filingDue, filingNote, FINISHED_MS, goalEffortOf, isArea, moveBlocked, movedNote, NOTE_FINISHED, NOTE_SESSIONS, goalState, sessionThread, topicDecisionsNote, topicWide, tracksGoals, type Decision } from "./goals.ts";
import { fitEffort, inference, type Choice, type Image, type ModelInfo } from "./models.ts";
import { checkBackAt, checkBackMessage, CHECK_BACK_PREFIX } from "./warm.ts";
import { breaksQuiet, summaryTitle } from "./quiet-hours.ts";
import { DIRECT_TOOLS, runComputerUse } from "./computer-use.ts";
import { addNotice, apply, dueForNameCheck, emptyTranscript, requestEnded, finishedWork, runningAgents, namedAfterFirstPrompt, nameDiffers, namingText, sessionName, userMessages, waitingOn, wakeAllowed, wakeMessage, withRenameNudge, type Item, type Status, type Transcript } from "./transcript.ts";
import { asksFirst, describePermission, permissionResult, permissionSummary, type AgentMode, type PermissionChoice, type PermissionView } from "./permissions.ts";

const cliSettings = (): Record<string, any> => {
  try { return JSON.parse(readFileSync(COPILOT_SETTINGS, "utf8")); } catch { return {}; }
};

export type Broadcast = (msg: Record<string, unknown>) => void;

const turnLive = (l: Live): boolean => l.t.status === "running" && !!l.t.turnLive;
const waitKey = (l: Live): string => JSON.stringify([waitingOn(l.t, l.shells) ?? null, turnLive(l)]);

/** `cloud` names a repository (owner/name) to run the session in a Copilot cloud sandbox on, instead of on this Mac. */
type CreateOptions = { cloud?: string; automation?: string; lead?: boolean; prompt?: string; images?: Image[]; agentMode?: AgentMode; parentId?: string; startedBy?: string; startedIn?: string; sessionId?: string; name?: string; cwd?: string; command?: { name: string; input: string } } & Choice;

interface Pending {
  requestId: string;
  /** For a question from a session with a creator: what the user said there since the creator last heard from it. */
  said?: string[];
  /** The runtime's id for the request, which its *.completed event carries when the request ends. */
  runtimeId?: string;
  kind: "ask" | "form" | "plan" | "permission";
  ts: string;
  /** For a worker's question: the lead it waits on before the user sees it, and when that began. */
  heldFor?: string;
  heldAt?: string;
  holdTimer?: NodeJS.Timeout;
  /** For a low-stakes question: the answer Switchyard gives if the user hasn't by its deadline. */
  fallback?: Fallback;
  fallbackTimer?: NodeJS.Timeout;
  question: string;
  choices?: string[];
  allowFreeform?: boolean;
  /** For a question: the pictures an answer may carry, when the runtime offers that. */
  images?: { allowedMimeTypes: string[]; maxBytesPerImage: number; maxCount: number };
  schema?: unknown;
  /** For a form: "url" asks the user to open `url` in the browser instead of filling in fields. */
  mode?: "form" | "url";
  url?: string;
  actions?: string[];
  recommended?: string;
  planContent?: string;
  permission?: PermissionView;
  /** The tool call a permission request is for, to match it to the runtime's announcement of it. */
  toolCallId?: string;
  /**
   * For a question a session asked while passing on questions from sessions it started: those
   * questions. Their canvases show beside it, and it closes once none of them is still waiting.
   */
  relays?: Relay[];
  resolve: (value: any) => void;
}

type Relay = { sessionId: string; requestId: string };
const relayKey = (r: Relay) => `${r.sessionId} ${r.requestId}`;

interface Live {
  rec: SessionRecord;
  t: Transcript;
  loaded: boolean;
  session?: CopilotSession;
  starting?: Promise<void>;
  /** Cancels that resume's wait for memory. */
  stopStarting?: AbortController;
  /** Being attached again in a runtime that kept it open, so its history replays as it stands, mid-turn or not. */
  reattaching?: boolean;
  /** The runtime being retired in a handover that it's live in; it moves to the new one once it's idle. */
  onOld?: OldRuntime;
  /** Questions cut off to move it out of an old runtime, which it's asked to ask again once it's moved. */
  reask?: Pending[];
  /** What cut them off: a runtime update, or moving the session to another effort. */
  reaskReason?: "runtime" | "move";
  /** A replay of the session's history in progress, shared by everyone waiting on it. */
  loading?: Promise<void>;
  /** Live events that arrived during that replay, to apply on top of it. */
  arrived?: any[];
  pending: Map<string, Pending>;
  /** The mode of the last message sent, or the runtime's latest switch; it decides whether tool use waits for the user. */
  mode?: AgentMode;
  /**
   * The mode the runtime holds for the session. A message's own mode covers only its turn; turns
   * nothing sent, like a scheduled prompt or a background task's notice, run in this one.
   */
  runtimeMode?: AgentMode;
  /** Goes up when the user stops or closes the session, so a resume or send still waiting gives up. */
  gen: number;
  idleSince: number;
  waitingSince?: number;
  /** Messages sent but not yet delivered to the agent, shown so nothing looks dropped. */
  outbox: Outgoing[];
  /** When one of this session's sub-agents last finished, live. */
  subagentEndedAt?: number;
  /** A message was accepted but its turn hasn't started; the session would lose it if parked now. */
  turnPending?: boolean;
  /** The filing move or close in progress, which the next one waits for. */
  filing?: Promise<void>;
  /** A turn started live since the session last told its creator it finished; replayed history never sets it. */
  reportTurn?: boolean;
  /** When the session's latest run of turns started live, so its reply leaves out earlier runs'. */
  turnSince?: string;
  /** Confirms with the runtime that an autopilot pause between turns hasn't really ended the request. */
  pauseCheck?: NodeJS.Timeout;
  /** Questions from sessions this one started that the current turn was told about; an ask_user in that turn passes them on. */
  relaying?: Set<string>;
  /** When this session last reported to its creator, so its next question carries only what the user said since. */
  heardAt?: string;
  /** Images sent with queued messages, by message id, so taking one back to edit keeps them. */
  queuedImages: Map<string, Image[]>;
  /** Steers whose user.message has arrived, in case the runtime still lists them. */
  landed: string[];
  /** Messages still in the outbox, to match the runtime's queue to what was sent. */
  sent: Sent[];
  /** Sends the runtime hasn't confirmed yet, whose messages may not be in its queue. */
  sending: number;
  /** When `sending` last went above 0. */
  sendingSince?: number;
  outboxTimer?: NodeJS.Timeout;
  /** The subscription whose events update this entry; a detached session's late events are dropped. */
  owner?: object;
  /**
   * Shell commands the agent left running in the background, attached to the session. The runtime
   * keeps the session running until they end, even after the agent's turn is over.
   */
  shells: string[];
  /** Detached shell commands still running. They outlive the agent's turn without keeping the session running. */
  detached: string[];
  /**
   * What the runtime said when background work finished after an autopilot request had ended. It
   * starts no turn for it; the result waits for the next message.
   */
  resultWaiting?: string;
  /** The user has been told about the result waiting, or Switchyard woke the session for it. */
  resultHandled?: boolean;
  /** When Switchyard last woke the session for background work, newest last. */
  wakes: number[];
  /** A wake was sent and its turn hasn't started yet. */
  waking?: boolean;
  /** When the session's current wait on its own background work began. */
  waitSince?: number;
  /** When the main agent's last turn ended. */
  turnEndedAt?: number;
  checkBackTimer?: NodeJS.Timeout;
  checkBackDue?: number;
  /** A check-back was sent and its turn hasn't ended yet. */
  checkingBack?: boolean;
  /** Switchyard asked for a handover to start the context fresh, and that turn hasn't ended yet (see fresh.ts). */
  freshing?: boolean;
  /** When it last asked. */
  freshAskedAt?: number;
  /** The session's todos, as of its last finished turn or sql call. */
  todos: Todos;
  /** Cancels a todos read still retrying, so a newer refresh replaces it rather than runs beside it. */
  todosRetry?: () => void;
  waitTimer?: NodeJS.Timeout;
  /** What the last summary broadcast said the session waits on (see settleWaiting). Reads by a reloading window don't change it. */
  waitShown?: string;
  /** How many /every and /after prompts the session had when last read; kept while it's parked, since they resume with it. */
  schedules: number;
  /** Those prompts as the runtime last listed them, to show which a pending question holds back. */
  scheduleEntries: ScheduleEntry[];
  /** When its schedules were last checked for runs missed while the Mac slept. */
  caughtUpAt?: number;
  /** Setup that changed on disk while the session was busy, to load again once it's idle. */
  reloadDue?: Set<SetupPart>;
  /** The end of each tool call's streamed shell output, so a URL split across chunks is still found. */
  outputTail: Map<string, string>;
  /** The shell each finished tool call ran in, by tool call, for output that streams in after it. */
  shellOf: Map<string, string>;
}

// Sessions this many levels below a top-level session can't create sessions of their own, so
// one orchestrator can't set off a chain of spawns. 1 means only top-level sessions spawn.
const MAX_DEPTH = Number(process.env.SWITCHYARD_MAX_DEPTH ?? 1);
const QUIET_MS = 20_000;
const PR_POLL_MS = 2 * 60_000;
// A send the runtime still hasn't confirmed after this long is hung, not on its way: on 2026-12-12 one
// never returned, and every broker update waited on it for two days.
const STUCK_SEND_MS = 120_000;
// How often having a session on screen is written down; the list only needs to know about the last day.
const VIEWED_EVERY_MS = 10 * 60_000;
const COMMANDS_FILE = join(STATE_DIR, "commands.json");
// A timer that runs every 15 seconds and comes back later than this means the Mac was asleep.
const SLEPT_MS = 60_000;
// How often the broker checks that the runtime host and its runtime are still running.
const WATCH_MS = 2000;
// How long after a runtime replacement before a crash of the new one is acted on.
const RETRY_MS = 15_000;
// How long an autopilot pause between turns lasts before the broker asks the runtime whether the request
// is still going. Across 136 continuations in session history the longest gap was 0.36 seconds.
const PAUSE_CHECK_MS = 3000;
// The composer states this limit too.
const SHELL_TIMEOUT_MS = 60_000;
export type ShellResult = { output: string; exitCode: number | null; error?: string; timedOut?: boolean };
type Command = { name: string; aliases: string[]; description: string; kind: string; hint?: string; choices: { name: string; description: string }[]; duringRun: boolean };
const SWITCHYARD_NOTE = `This session runs in Switchyard, a local web UI for Copilot sessions, not the terminal CLI. Terminal keys and TUI-only commands don't apply. In Switchyard the user stops a run with the Stop button, Esc twice or Ctrl+C in the message box; closes a session with /exit or /close, the × on its row in the session list, or "Close session" in its ⋯ menu; and restarts the broker with /restart. Type / in the message box for the slash commands Switchyard supports. Switchyard's session list shows the session's name, which starts as the first message: call rename_session once the task is clear, and again if the work moves on to a different task. create_session makes a session nested under this one, for work this session oversees; when one of those stops on a question, child_questions lists it and answer_child_question answers it if your task already tells you the answer (the user sees the question too, so leave real decisions to them). Sessions you start, with create_session or the API below with from, report back on their own: you get a message with the reply each time one ends a turn, and with the question when one asks something, so book no check for them. Keep each session to one topic, so long sessions don't sprawl. When a user message starts a topic unrelated to this session's work (not a follow-up, correction or step toward it), don't take it on here: start a top-level session for it the way the New session button does, POST http://127.0.0.1:${PORT}/api/efforts/<effort id>/sessions with JSON {prompt, name} and no from, so it files itself into the right goal or area. Write its prompt to stand alone: the user's words plus what it needs from this thread. Reply here in one line with its name, and carry on with this session's work. Whenever you mention another session to the user, put its link on its name or the words that mean it, like [the worker](http://127.0.0.1:${PORT}/s/<id>), never a bare address in parentheses. When the user asks for a separate session, do the same. For a session this one oversees, add from to that JSON; give a short name, or the prompt becomes it. Add "cloud": "owner/repo" to run it in a Copilot cloud sandbox on that repository instead of on this Mac. A cloud session can't message you, so when you need its result, book a check (see below) that reads GET http://127.0.0.1:${PORT}/api/sessions/<its id>/items: status "idle" means it finished and its last assistant item is the answer, and pending lists questions it waits on. It runs in your own mode. Add model or effort only when the user named one. The effort id is the name of the session's folder under ~/src/efforts, and from is your own session id (your folder under ~/.copilot/session-state), so the list nests the new session under yours until yours is closed. It's still a separate session, not a sub-agent: say so when you start it, and that closing this one moves it to the top level. To check back later on something no job of yours will report (a RAID sync, a delivery, a slow review) without the user having to ask, schedule a prompt on this session the way the user's /every and /after do: POST http://127.0.0.1:${PORT}/api/sessions/<session id>/command with JSON {"name": "every", "input": "15m <prompt>"} ("after" runs once); the session id is the name of the session's folder under ~/.copilot/session-state. Book the check before ending the turn that starts or takes over the work. The prompt names the whole job, the live source to read and what counts as finished. On work that takes hours, check every 30 to 60 minutes and report verified progress or a blocker at least hourly. Check something slower, like a delivery, only as often as it changes. A one-time check that finds the job still running books the next one. Have the prompt stop its schedule only once the whole job is verified done, cancelled, or handed to something that reports it: a pilot or first item that went fine isn't done. {"name": "every", "input": ""} lists the ids and {"name": "every", "input": "stop <id>"} stops one. When the check only reads a status (a queue, a download, a RAID sync) and needs no judgment until it changes, use a watch instead: POST http://127.0.0.1:${PORT}/api/sessions/<session id>/watches with JSON {"name", "command", "every": "10m", "until": "<regex>"} (until is optional; add "wake": "details" when the first line holds counts that change on their own). Switchyard runs the command as a script, shows its first output line as the session's status line, and messages you only when the output changes, the command fails, or the output matches until, which ends the watch. Unlike a scheduled prompt, it keeps running while a question waits on the user. Have the command print only what matters, with no timestamps. DELETE .../watches/<id> stops one. Work that reports its own outcome, like a sub-agent or an async shell that isn't detached, needs no scheduled check. Switchyard shows canvases beside the chat, and seeing something there often beats reading about it. Be inventive, and show what would help the user understand or decide without waiting to be asked: a Page holds markdown, sortable tables, boards, forms, images, a live local page and free HTML with scripts, so it can draw a diagram of how something works, a chart of numbers you pulled, a timeline, a mockup or live preview of the UI you're changing, or before and after side by side. Before sending a reply that explains how something works, compares things, lays out steps or reports on several things, decide what in it the user could see rather than read, and put that on a Page. Length isn't the test: a small flow diagram can beat three sentences, and the user would rather see a picture they didn't need than miss one that helped. Here the user sees every reply and canvas, not only a final summary. At a minimum, an explanation of a mechanism with three or more parts or steps gets a diagram on a Page, and any table bigger than 3 rows by 3 columns, a status of more than three things, a plan or a timeline goes on a Page, not in chat, even when chat would be quicker; the chat reply gives the short version and your recommendation. ${NEXT_STEP_NOTE} Questions and decisions still go through ask_user, which flags the session as needing the user. That includes an open offer, like "tell me which ones you want": in prose it scrolls away under later messages and gets forgotten. A low-stakes question can end with "If no answer by 9:30 AM, I'll go with \"<choice>\"." and Switchyard answers it with that choice then; never for anything costly or hard to undo. Keep each choice to a few words. In the question, explain any name the user hasn't seen. Say what each choice does and what it leaves unchanged. A Page form is only for values they fill in together, like settings or a list, and the chat reply says it's waiting. Use Choices when the user picks between options, especially visual ones. Keep updating an open page with set_block as the work moves, rather than opening another or reopening it, which replaces the whole page. A session can have several canvases and the user may have hidden them, so when a reply points to one, name it by its title (on the "Old NAS wipe" page, not "on the page"); the timeline links each canvas you open or update by that title. When the user wants a Page at hand beyond this task (a daily list, a review board they'll keep coming back to), pin it to the sidebar's icon bar as an add-on: POST http://127.0.0.1:${PORT}/api/addons with JSON {sessionId, instanceId, icon} (icon is one emoji). It opens full-window from there, answers from it still come to this session, and PATCH /api/addons/<id> with {count} puts a number on its button for what waits on the user (0 clears it). A tool the user will use again without you, such as a triage page whose buttons move files, is an add-on folder instead: Add-ons under Setup in Switchyard's README (${ROOT}README.md) has the format; put it where the user's instructions say their Switchyard additions belong. Both are landing spots: places the user goes back to for help that keeps coming up. When the user asks for the kind of recurring help they've asked for in other conversations, such as the same daily list or the same status check, offer with ask_user to build it a landing spot in their own layer, your pick marked (Recommended). When it would start a new kind of thing in their life, such as tracking a habit, ask before building anything.`;
const PARK_AFTER_MS = Number(process.env.SWITCHYARD_PARK_MINUTES ?? 30) * 60_000;

export function cleanEnv(): Record<string, string | undefined> {
  // Inherited COPILOT_* supervisor variables make a nested copilot stall. Switchyard sends its
  // own notifications, so the runtime's are off. SWITCHYARD tells hooks where they run, so one
  // that only brings news can leave it to the notices strip instead of the session's context.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("COPILOT_")));
  return { ...env, COPILOT_DISABLE_DESKTOP_NOTIFICATIONS: "1", SWITCHYARD: "1" };
}

/**
 * The CLI's bundled plugins (Computer Use, Browser Use). A headless runtime registers none of its
 * own and expects the host to name them; the runtime still enables each only when the user's
 * settings do. They ship beside the SDK that bin/switchyard links, in the newest installed CLI.
 */
function builtinPluginDirs(): string[] {
  const plugins = join(realpathSync(join(ROOT, "vendor/copilot-sdk")), "..", "plugins");
  return ["computer-use", "browser-use"].map((name) => join(plugins, name)).filter((dir) => existsSync(dir));
}

/**
 * When a session's history was last written, as a stand-in for when it went idle, so a session
 * that was idle before the broker restarted isn't counted idle only from the restart. Now, for a
 * session with no history yet.
 */
function lastWritten(file: string): number {
  try { return Math.min(Date.now(), statSync(file).mtimeMs); } catch { return Date.now(); }
}

interface OldRuntime {
  client: CopilotClient;
  host: HostInfo;
  /** Detached commands still running under it, which it stays for. */
  keptFor?: number[];
}

export class Hub {
  private client!: CopilotClient;
  private host?: HostInfo;
  /** Runtimes being retired in handovers, oldest first, while sessions busy in them finish (see handover). */
  private olds: OldRuntime[] = [];
  private drainTimer?: NodeJS.Timeout;
  private draining = false;
  /** A new runtime host is started and waits for the next broker, which takes this one's sessions as the old ones. */
  handingOver = false;
  private nextHost?: HostInfo;
  private live = new Map<string, Live>();
  private parkTimer?: NodeJS.Timeout;
  /** Sessions being created, which aren't in `live` until the runtime has made them. */
  private creating: string[] = [];
  /** Why each session's last create_session failed, which the runtime hides from its agent. */
  private createFailures = new Map<string, string>();
  /** A lead being started, by effort, so two messages at once don't start two. */
  private leadStarting = new Map<string, Promise<{ id: string; intro: string }>>();
  /** Sessions that handed their work over with file_session, to the session they handed it to. */
  private handedTo = new Map<string, string>();
  private scanTimer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  /** What each conversation made, and how many things that is for each session's summary. */
  private readonly madeIndex = new MadeIndex();
  private madeCounts = new Map<string, number>();
  private naming?: Promise<void>;
  private madeTimer?: NodeJS.Timeout;
  private prTimer?: NodeJS.Timeout;
  /** The next step of each PR a conversation made, by URL, as last read from GitHub. */
  private prs = new Map<string, { next: string; done: boolean }>();
  /** The next step of each open PR, by the top-level conversation that made it. */
  private convPrs = new Map<string, string[]>();
  /** Conversations whose worktrees are being tidied right now. */
  private tidying = new Set<string>();
  /** Sessions whose held reports are being passed on now, so a second idle doesn't send them twice. */
  private passing = new Set<string>();
  private watchTimer?: NodeJS.Timeout;
  private sleepTimer?: NodeJS.Timeout;
  private lastTick = Date.now();
  /** When the Mac last woke, if sessions may still have schedules it slept through. */
  private wokeAt?: number;
  private catchingUp = false;
  private modelCache?: ModelInfo[];
  /** The last slash command list seen in each effort folder, so a session that doesn't exist yet can offer them. */
  private commandCache: Record<string, Command[]> = (() => { try { return JSON.parse(readFileSync(COMMANDS_FILE, "utf8")); } catch { return {}; } })();
  private readonly scanner = new ExternalScanner();
  private externals: (External & { effortId?: string })[] = [];
  private replays = new ReplayCache();
  /** Setup changed on disk since the runtime started, which sessions it starts or resumes would otherwise miss. */
  private setupChanged = new Set<SetupPart>();
  private readonly setup = new SetupWatcher(() => ({
    instructions: [join(COPILOT_HOME, "instructions"), join(COPILOT_HOME, "copilot-instructions.md")],
    skills: [join(COPILOT_HOME, "skills"), join(COPILOT_HOME, "layer-skills"), ...(cliSettings().skillDirectories ?? [])],
    hooks: [join(COPILOT_HOME, "hooks")],
  }), (parts) => this.reloadSetup(parts));

  private readonly store: Store;
  private readonly resources: ResourceMonitor;
  private readonly broadcast: Broadcast;
  private readonly metrics: Metrics;

  constructor(store: Store, resources: ResourceMonitor, metrics: Metrics, broadcast: Broadcast) {
    this.store = store;
    this.resources = resources;
    this.metrics = metrics;
    this.broadcast = (msg) => {
      const l = msg.type === "session" ? this.live.get((msg.session as { id?: string } | undefined)?.id ?? "") : undefined;
      if (l) l.waitShown = waitKey(l);
      broadcast(msg);
      // A session passing this one's question on shows its canvases, so it changes when they do.
      if (l) for (const r of this.relayers(l.rec.id)) broadcast({ type: "session", session: this.summary(r) });
      // A helper's work shows in its conversation's state.
      const top = l && this.live.get(this.topId(l.rec) ?? "");
      if (top && top !== l) broadcast({ type: "session", session: this.summary(top) });
    };
    // What the user sends from a canvas answers the question card the session is waiting on, if any,
    // so the canvas and the card can't disagree. Otherwise it goes as a message, keeping the session
    // in the mode it's in so it doesn't turn approvals off.
    const fromCanvas = async (sessionId: string, text: string, label: string) => {
      if (!this.answerWithPick(sessionId, text, label)) await this.send(sessionId, text, "next", this.live.get(sessionId)?.mode);
    };
    const changed = (sessionId: string, instanceId: string) => this.broadcast({ type: "canvas", sessionId, instanceId });
    this.choices = new Choices(fromCanvas, changed);
    this.pages = new Pages(fromCanvas, (sessionId, instanceId) => {
      changed(sessionId, instanceId);
      if (this.store.addons().some((a) => a.sessionId === sessionId && a.instanceId === instanceId)) this.broadcastAddons();
    });
  }

  /** Add-ons from folders in addons.d, set by main.ts. */
  folders?: AddOnFolders;

  /**
   * The icon bar's add-ons: pages pinned to it, each with its page's title and revision, then the
   * folders in addons.d. A revision lets a window mark one that changed since it was looked at.
   */
  addons(): ((AddOn & { kind: "page"; name: string; rev?: number; gone?: boolean }) | FolderAddOn)[] {
    const pinned = this.store.addons().map((a) => {
      const page = this.pages.page(a.sessionId, a.instanceId);
      return { ...a, kind: "page" as const, name: a.title || page?.title || a.instanceId, rev: page?.rev, ...(page ? {} : { gone: true }) };
    });
    return [...pinned, ...(this.folders?.view() ?? [])];
  }

  broadcastAddons(): void {
    this.broadcast({ type: "addons", addons: this.addons() });
  }

  /** Switchyard's own canvas, for showing options to pick from. */
  readonly choices: Choices;
  /** Switchyard's own canvas for a page of tables, boards, forms and free HTML. */
  readonly pages: Pages;

  /**
   * Called each time the broker connects to a runtime, including a replacement for one that stopped
   * answering. `adopted` says the runtime was already running, kept by its host across a broker
   * restart; the call comes once the sessions it kept open are attached again, so they count as busy.
   */
  onRuntimeStart?: (host: HostInfo, adopted: boolean) => void;
  /** Whether it's quiet hours now, when notifications wait (see alert). */
  quietHours: () => boolean = () => false;
  /** Top-level sessions that finished during quiet hours, for the summary when they end. */
  private finishedQuietly = new Set<string>();
  private readonly askedTimes = new AskedTimes(join(STATE_DIR, "asked.json"));
  readonly watches = new Watches(join(STATE_DIR, "watches.json"), {
    wake: (w, message, failed) => this.wakeForWatch(w, message, failed),
    changed: (id) => { const l = this.live.get(id); if (l) this.broadcast({ type: "session", session: this.summary(l) }); },
  });

  async start(): Promise<void> {
    // The server is already answering, and windows reconnect within a second of a restart. Saved
    // sessions must be listed before the slow runtime start, or those windows get a snapshot without
    // them and nothing sends a parked session again.
    for (const rec of this.store.sessions()) this.entry(rec);
    const adopted = await this.startRuntime();
    for (const l of this.live.values()) this.checkCloud(l);
    await this.adoptOlds();
    // Scheduled sessions wait for the reattach, so one the runtime kept open isn't resumed from disk instead.
    Promise.all([adopted ? this.reattach() : Promise.resolve(this.forgetAttached()), this.reattachOld()])
      .then(() => {
        // Reports held for a session the runtime no longer has open go to it now, which resumes it.
        for (const l of this.live.values()) if (!l.session && !l.rec.closedAt) this.passHeld(l);
        // A session still waiting for memory when the last broker stopped starts now, the same way.
        for (const l of this.live.values()) if (l.rec.queuedStart && !l.session && !l.starting && !l.rec.closedAt) this.startQueued(l);
        this.adoptStrays();
      })
      .then(() => this.onRuntimeStart?.(this.host!, adopted))
      .then(() => this.resumeScheduled())
      .catch((e) => console.error("resuming sessions failed", e));
    this.healthTimer = setInterval(() => this.checkHealth(), 30_000);
    this.madeTimer = setInterval(() => this.refreshMade().catch((e) => console.error("reading what sessions made failed", e)), 60_000);
    this.refreshMade().catch((e) => console.error("reading what sessions made failed", e));
    const pollPrs = () => {
      this.pollPrs().catch((e) => console.error(`switchyard: couldn't read PR states: ${e.message}`));
      this.rewatchGreenPrs().catch((e) => console.error(`switchyard: couldn't check green PRs: ${e.message}`));
    };
    this.prTimer = setInterval(pollPrs, PR_POLL_MS);
    pollPrs();
    this.watchTimer = setInterval(() => this.watchRuntime(), WATCH_MS);
    this.parkTimer = setInterval(() => this.autoPark(), 15_000);
    this.sleepTimer = setInterval(() => this.catchUpAfterSleep().catch((e) => console.error("catching up schedules failed", e)), 15_000);
    this.setup.start();
    const scan = () => this.scanExternal().catch((e) => console.error("external scan failed", e)).finally(() => {
      this.scanTimer = setTimeout(scan, 10_000);
    });
    scan();
  }

  /** Connects to the runtime host, starting one if there's none to adopt; says whether it adopted one. */
  private async startRuntime(): Promise<boolean> {
    const builtinDirectories = builtinPluginDirs();
    const { client, host, adopted } = await connectHost({
      mode: "coding-agent",
      ...(builtinDirectories.length ? { plugins: { builtinDirectories } } : {}),
    }, cleanEnv());
    this.client = client;
    this.host = host;
    ownRoots.clear();
    ownRoots.add(host.pid);
    for (const o of this.olds) ownRoots.add(o.host.pid);
    this.setupChanged.clear();
    return adopted;
  }

  /**
   * Resumes each session the last broker had open, which the runtime host kept open, some perhaps
   * mid-turn. Resuming an open session doesn't interrupt it, and the host passes on any question or
   * permission request still waiting for an answer.
   */
  private async reattach(): Promise<void> {
    const held = heldBy(this.host?.runtimePid);
    const open = [...this.live.values()].filter((l) => (l.rec.attached && !l.rec.onOldRuntime || held(l.rec.id)) && !l.rec.closedAt);
    if (!open.length) return;
    console.log(`switchyard: attaching again to ${open.length} session(s) the runtime kept open`);
    await Promise.all(open.map(async (l) => {
      l.starting ??= this.resumeLive(l, true).finally(() => { l.starting = undefined; });
      await l.starting.catch((e) => console.error(`switchyard: couldn't attach to ${this.title(l)} again: ${e.message}`));
    }));
  }

  /** A new runtime has none of the sessions an earlier one had open. */
  private forgetAttached(): void {
    for (const l of this.live.values()) if (l.rec.attached && !l.rec.onOldRuntime) this.store.updateSession(l.rec.id, { attached: undefined });
  }

  /** Connects to the runtimes being retired in handovers that are still running. */
  private async adoptOlds(): Promise<void> {
    this.olds = await connectOldHosts({ mode: "coding-agent" }).catch((e) => { console.error(`switchyard: couldn't reach the old runtime hosts: ${e.message}`); return []; });
    if (!this.olds.length) return;
    for (const old of this.olds) {
      ownRoots.add(old.host.pid);
      console.log(`switchyard: sessions still busy in runtime host ${old.host.pid} (Copilot CLI ${old.host.cli ?? "unknown"}) move to the new runtime once they're idle`);
    }
    this.drainTimer = setInterval(() => this.drain().catch((e) => console.error("moving sessions to the new runtime failed", e)), 5000);
  }

  /** Attaches again to the sessions the old runtimes hold; any they no longer can, resume from disk. */
  private async reattachOld(): Promise<void> {
    // A session an old runtime still holds open counts too, even if a broker lost track of it.
    const holders = this.olds.map((o) => ({ o, held: heldBy(o.host.runtimePid) }));
    // An older broker recorded only that a session was in the old runtime, when there was just one.
    const where = (l: Live) => holders.find(({ o, held }) => l.rec.onOldRuntime === o.host.pid || held(l.rec.id))?.o
      ?? (l.rec.onOldRuntime === true ? this.olds[0] : undefined);
    const open = [...this.live.values()].filter((l) => l.rec.onOldRuntime || (!l.rec.closedAt && holders.some(({ held }) => held(l.rec.id))));
    await Promise.all(open.map(async (l) => {
      const old = where(l);
      if (!old || l.rec.closedAt) return this.store.updateSession(l.rec.id, { attached: undefined, onOldRuntime: undefined });
      l.starting ??= this.resumeLive(l, true, old.client).finally(() => { l.starting = undefined; });
      await l.starting.catch((e) => console.error(`switchyard: couldn't attach to ${this.title(l)} in the old runtime: ${e.message}`));
    }));
    if (this.olds.length) await this.drain();
  }

  /**
   * Starts a runtime on the newest installed CLI, and the host code on disk, beside the one in use,
   * so an update doesn't wait for every session to be idle. The caller then restarts the broker,
   * onto the new CLI's SDK: the next broker sends new sessions, and idle ones resumed by a message,
   * to the new runtime, and moves each session still busy in the old one over once it's idle (see
   * drain). Runtimes still retiring from earlier handovers carry on beside both. Says why not
   * instead, when it can't: memory is tight, this broker already started one, or the new CLI speaks
   * a different protocol than a runtime it would have to drive, current or retiring.
   */
  async handover(): Promise<string | undefined> {
    if (this.handingOver) return "a handover to a new runtime is already under way";
    if (!this.host) return "no runtime host to hand over from";
    const newest = newestCli();
    const protocol = newest ? sdkProtocol(newest) : undefined;
    const theirs = await Promise.all([this.client, ...this.olds.map((o) => o.client)].map((c) => c.getStatus().then((s) => s.protocolVersion, () => undefined)));
    const blocked = theirs.map((p) => handoverBlocker(this.resources.current, p, protocol)).find(Boolean);
    if (blocked) return blocked;
    const next = await startNextHost(this.host, cleanEnv()).catch((e) => e as Error);
    if (next instanceof Error) return `the new runtime didn't start: ${next.message}`;
    this.handingOver = true;
    this.nextHost = next;
    // Started from this broker, so it's in this broker's process tree until the broker exits.
    ownRoots.add(next.pid);
    console.log(`switchyard: started runtime host ${next.pid} (runtime ${next.runtimePid}, Copilot CLI ${next.cli ?? "unknown"}); host ${this.host.pid} keeps its sessions until they're idle`);
    return undefined;
  }

  /** The sessions still in each runtime being retired. */
  /** The CLI version the runtime in use came from. */
  runtimeCli(): string | undefined {
    return this.host?.cli;
  }

  oldRuntimes(): { pid: number; cli?: string; sessions: string[] }[] {
    return this.olds.map((o) => ({ pid: o.host.pid, cli: o.host.cli, sessions: [...this.live.values()].filter((l) => l.onOld === o && l.session).map((l) => this.title(l)) }));
  }

  /**
   * Moves each session in an old runtime that's idle over to the new one: parked there, then
   * resumed here from its history, with its schedules set up again. One idle long enough to be
   * parked anyway is only parked. A detached command it started carries on without it. One that has
   * waited QUESTION_MOVE_MS on a question has it cut off and moves too, then asks it again here, so
   * an unanswered question doesn't keep a runtime running. An old runtime stops once it holds no
   * sessions. One that stops answering takes its sessions with it, and they resume from disk like
   * any parked session.
   */
  private async drain(): Promise<void> {
    if (!this.olds.length || this.draining) return;
    this.draining = true;
    try {
      for (const old of [...this.olds]) await this.drainOne(old);
    } finally {
      this.draining = false;
    }
  }

  private async drainOne(old: OldRuntime): Promise<void> {
    const answers = await Promise.race([old.client.ping("drain").then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]);
    if (!answers) {
      console.error(`switchyard: the old runtime host (pid ${old.host.pid}) stopped answering; its sessions resume from disk`);
      for (const l of this.live.values()) {
        if (l.onOld !== old || !l.session) continue;
        this.detach(l);
        this.dropPending(l, () => true, "parked");
        this.setStatus(l, "parked");
        this.unload(l);
      }
      return await this.retireOld(old);
    }
    for (const l of [...this.live.values()]) {
      if (l.onOld !== old || !l.session || l.starting) continue;
      if (this.questionStale(l)) await this.cutQuestion(l, `has waited ${Math.round((Date.now() - l.waitingSince!) / 60_000)} min on a question in the old runtime; moving it to ask again in the new one`);
      if (!this.idleNow(l, true)) continue;
      const resume = Date.now() - l.idleSince < PARK_AFTER_MS || l.schedules > 0 || watching(l.rec.prWatch) || !!l.reask;
      try {
        await this.park(l.rec.id, false, true);
      } catch {
        continue;
      }
      console.log(`switchyard: moved ${this.title(l)} out of the old runtime${resume ? " into the new one" : ", parked"}`);
      if (resume && !l.session) await this.resume(l.rec.id).catch((e) => console.error(`switchyard: couldn't resume ${this.title(l)} in the new runtime: ${e.message}`));
      this.askAgain(l);
    }
    if ([...this.live.values()].some((l) => l.onOld === old && (l.session || l.starting))) return;
    // An older host kills detached commands as it stops, so it stays until they've finished.
    const running = old.host.sparesDetached ? [] : await detachedUnder(old.host.pid);
    if (running.length) {
      if (!old.keptFor) console.log(`switchyard: keeping the old runtime host ${old.host.pid} until ${running.length > 1 ? `${running.length} detached commands` : "a detached command"} under it finish${running.length > 1 ? "" : "es"} (pid ${running.join(", ")})`);
      old.keptFor = running;
      return;
    }
    await this.retireOld(old);
  }

  /** Waiting on nothing but questions, for QUESTION_MOVE_MS. */
  private questionStale(l: Live): boolean {
    return this.onlyAsking(l) && !!l.waitingSince && Date.now() - l.waitingSince >= QUESTION_MOVE_MS;
  }

  /** Waiting on questions and nothing else, so cutting them off and asking again loses nothing. */
  private onlyAsking(l: Live): boolean {
    return l.t.status === "waiting" && l.pending.size > 0 && [...l.pending.values()].every((p) => p.kind === "ask")
      && !l.t.subagents.size && !l.shells.length && !l.outbox.length && !l.turnPending;
  }

  /** Stops the turn waiting on the questions, and keeps them to ask again once the session has moved. */
  private async cutQuestion(l: Live, why: string, reason: Live["reaskReason"] = "runtime"): Promise<void> {
    const asks = [...l.pending.values()];
    console.log(`switchyard: ${this.title(l)} ${why}`);
    l.reask = asks;
    l.reaskReason = reason;
    await this.abort(l.rec.id).catch((e) => console.error(`switchyard: couldn't stop ${this.title(l)} to move it: ${e.message}`));
    for (let waited = 0; waited < 15_000 && !this.idleNow(l, true); waited += 250) await new Promise((r) => setTimeout(r, 250));
  }

  private askAgain(l: Live): void {
    const asks = l.reask;
    const session = l.session;
    if (!asks || !session) return;
    l.reask = undefined;
    const reason = l.reaskReason;
    l.reaskReason = undefined;
    // Marked as the system's, so it isn't counted as the user's message here or in events.jsonl.
    session.send({ prompt: reaskMessage(asks, reason), mode: "enqueue", agentMode: l.mode ?? "autopilot", source: "system" } as any)
      .catch((e: any) => console.error(`switchyard: couldn't ask ${this.title(l)} to ask its question again: ${e.message}`));
  }

  private async retireOld(old: OldRuntime): Promise<void> {
    if (!this.olds.includes(old)) return;
    this.olds = this.olds.filter((o) => o !== old);
    if (!this.olds.length) clearInterval(this.drainTimer);
    for (const l of this.live.values()) if (l.rec.onOldRuntime === old.host.pid) this.store.updateSession(l.rec.id, { attached: undefined, onOldRuntime: undefined });
    await Promise.race([old.client.stop().catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]);
    await stopHost(old.host);
    ownRoots.delete(old.host.pid);
    console.log(`switchyard: stopped the old runtime host ${old.host.pid}${this.olds.length ? "" : "; every session is in the new runtime"}`);
  }

  /**
   * Idle with nothing it's waiting on or about to take in, so parking it loses nothing. With
   * `detachedOk`, a detached command still running doesn't count: it runs on without the session.
   */
  private idleNow(l: Live, detachedOk = false): boolean {
    return (l.t.status === "idle" || l.t.status === "failed") && !l.pending.size && !l.t.subagents.size && !l.turnPending && !l.outbox.length && !l.shells.length && (detachedOk || !l.detached.length) && !l.resultWaiting
      && Date.now() - (l.subagentEndedAt ?? 0) >= QUIET_MS;
  }

  private healthFailures = 0;
  private checkingHealth = false;
  /** Set while a crashed or stuck runtime is replaced; anything that needs the runtime waits for it. */
  private recovering?: Promise<void>;
  private recoveredAt = 0;

  /**
   * A runtime that hangs still has its PID, so a ping every 30 seconds catches it; two misses in a
   * row replace it. One that crashed is caught sooner, by watchRuntime.
   */
  private async checkHealth(): Promise<void> {
    if (this.checkingHealth || this.recovering) return;
    this.checkingHealth = true;
    try { await this.restartIfStuck(); } finally { this.checkingHealth = false; }
  }

  private async restartIfStuck(): Promise<void> {
    const ok = await Promise.race([
      this.client.ping("health").then(() => true, () => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
    ]);
    this.healthFailures = ok ? 0 : this.healthFailures + 1;
    if (this.healthFailures < 2) return;
    await this.recover("runtime stopped answering");
  }

  /**
   * Replaces a runtime that crashed within WATCH_MS of it going. A replacement that crashes straight
   * away again waits RETRY_MS, so a runtime that can't start isn't restarted in a tight loop.
   */
  private watchRuntime(): void {
    if (this.recovering || !this.host || !runtimeGone(this.host) || Date.now() - this.recoveredAt < RETRY_MS) return;
    this.recover("the runtime exited").catch((e) => console.error("runtime restart failed", e));
  }

  /** Waits out a runtime replacement if one is due or under way, and says whether there was one. */
  private async recoverIfGone(): Promise<boolean> {
    if (this.recovering) return this.recovering.then(() => true);
    if (!this.host || !runtimeGone(this.host)) return false;
    await this.recover("the runtime exited");
    return true;
  }

  /**
   * Every live session went with the runtime. Each shows as recovering until the new runtime is up,
   * then as parked: it resumes from disk the next time it's used, or straight away if it has
   * scheduled prompts. A message sent meanwhile waits for the new runtime and resumes its session.
   */
  private recover(why: string): Promise<void> {
    if (this.recovering) return this.recovering;
    console.error(`switchyard: ${why}; restarting it`);
    this.healthFailures = 0;
    const lost = [...this.live.values()].filter((l) => l.session && !l.onOld);
    for (const l of lost) {
      this.detach(l);
      this.dropPending(l, () => true, "recovering");
      this.setStatus(l, "recovering");
    }
    this.recovering = (async () => {
      await this.client.forceStop().catch(() => {});
      if (this.host) await stopHost(this.host);
      await this.startRuntime().then((adopted) => this.onRuntimeStart?.(this.host!, adopted), (e) => console.error("runtime restart failed", e));
    })().finally(() => {
      this.recovering = undefined;
      this.recoveredAt = Date.now();
      // One a message is already resuming is "starting" by now.
      for (const l of lost) {
        if (l.session || l.starting || l.t.status !== "recovering") continue;
        this.setStatus(l, "parked");
        this.unload(l);
      }
      this.resumeScheduled().catch((e) => console.error("resuming scheduled sessions failed", e));
    });
    return this.recovering;
  }

  /**
   * /every and /after prompts run only while their session is live, so a session that had open
   * ones when the runtime went away is resumed, one at a time and as memory allows, so they carry on.
   * One the user parked stays parked: that paused its schedules on purpose.
   */
  private async resumeScheduled(): Promise<void> {
    for (const l of [...this.live.values()]) {
      if (l.session || l.rec.closedAt || l.rec.parkedByHand || this.store.effort(l.rec.effortId)?.archivedAt) continue;
      // A PR watcher lives in the runtime, so one that was watching starts again as it resumes.
      const pr = watching(l.rec.prWatch);
      const open = pr ? [] : await openSchedulesIn(join(SESSION_STATE_DIR, l.rec.id, "events.jsonl")).catch(() => []);
      if ((!open.length && !pr) || l.session || l.rec.closedAt) continue;
      console.log(`switchyard: resuming ${this.title(l)} so its ${pr ? "PR watcher" : "scheduled prompts"} run`);
      try {
        await this.ensureLive(l);
        await this.rearmSchedules(l);
      } catch (e: any) {
        console.error(`couldn't resume ${this.title(l)} for its scheduled prompts: ${e.message}`);
      }
    }
  }

  /**
   * The runtime lists the schedules a resumed session had, but only starts their timers when a
   * message arrives. A session resumed without one gets each set up again from now through /every
   * or /after, which do start a timer. Ids change and intervals restart. A message on its way, or a
   * turn, would start the timers anyway, so this leaves those sessions alone.
   */
  private async rearmSchedules(l: Live): Promise<void> {
    const session = l.session;
    if (!session || l.t.status !== "idle" || l.turnPending || l.outbox.length) return;
    for (const e of (await session.rpc.schedule.list()).entries) {
      const again = recreateCommand(e);
      if ("skip" in again) {
        console.log(`switchyard: left schedule #${e.id} in ${this.title(l)} waiting for a message: ${again.skip}`);
        continue;
      }
      // Set up the new one first, so a refusal leaves the old one in place.
      if (await this.scheduleCommand(l, session, again)) await session.rpc.schedule.stop({ id: e.id });
    }
    await this.refreshSchedules(l);
  }

  /** Runs an /every or /after command; false, with the reason logged, if the runtime refused it. */
  private async scheduleCommand(l: Live, session: CopilotSession, c: { name: string; input: string }): Promise<boolean> {
    const r: any = await session.rpc.commands.invoke({ ...c, origin: "user" } as any).catch((err) => ({ kind: "error", text: String(err?.message ?? err) }));
    if (r.kind === "text" && /^Scheduled #\d+/.test(r.text ?? "")) return true;
    console.error(`switchyard: couldn't run /${c.name} ${c.input.split(" ")[0]} in ${this.title(l)}: ${r.text ?? r.kind}`);
    return false;
  }

  /**
   * Notices the Mac waking from the gap in this timer's ticks. Once the user is back, it runs each
   * schedule that came due while the Mac slept (see missedSchedules), in sessions idle by then or
   * as each goes idle. Waiting for the user keeps prompts from running in the Mac's maintenance wakes.
   */
  private async catchUpAfterSleep(): Promise<void> {
    const now = Date.now();
    if (now - this.lastTick > SLEPT_MS) {
      console.log(`switchyard: the Mac was asleep for ${Math.round((now - this.lastTick) / 60_000)} min`);
      this.wokeAt = now;
    }
    this.lastTick = now;
    const wokeAt = this.wokeAt;
    if (!wokeAt) return;
    const due = [...this.live.values()].filter((l) => l.session && l.schedules > 0 && (l.caughtUpAt ?? 0) < wokeAt);
    if (!due.length) return void (this.wokeAt = undefined);
    if (this.catchingUp) return;
    this.catchingUp = true;
    try {
      const idle = await userIdleMs();
      if (idle !== undefined && idle > Date.now() - wokeAt) return;
      for (const l of due) await this.catchUpSchedules(l, wokeAt).catch((e) => console.error(`switchyard: couldn't catch up ${this.title(l)}'s schedules: ${e.message}`));
    } finally {
      this.catchingUp = false;
    }
  }

  private async catchUpSchedules(l: Live, wokeAt: number): Promise<void> {
    const session = l.session;
    if (!session || l.t.status !== "idle" || l.turnPending || l.outbox.length) return;
    l.caughtUpAt = Date.now();
    const { entries } = await session.rpc.schedule.list();
    const runs = await lastScheduleRunsIn(join(SESSION_STATE_DIR, l.rec.id, "events.jsonl"));
    for (const e of missedSchedules(entries, runs, wokeAt)) {
      console.log(`switchyard: running schedule #${e.id} in ${this.title(l)} now, since it came due while the Mac slept`);
      let ok = true;
      for (const c of catchUpCommands(e)) ok = ok && (await this.scheduleCommand(l, session, c));
      if (ok) await session.rpc.schedule.stop({ id: e.id });
    }
    await this.refreshSchedules(l);
  }

  /** The runtime client, once any replacement under way has started. */
  private async runtime(): Promise<CopilotClient> {
    await this.recovering;
    return this.client;
  }

  /**
   * Models to choose from, and the choice a new session starts with: the CLI's own settings
   * (what a terminal session would use), so a new session never runs on an unnamed default.
   */
  async models() {
    this.modelCache ??= (await (await this.runtime()).listModels())
      .filter((m: any) => m.policy?.state !== "disabled")
      .map((m: any) => ({
        id: m.id,
        name: m.name,
        efforts: m.supportedReasoningEfforts ?? [],
        defaultEffort: m.defaultReasoningEffort,
        longContext: !!m.billing?.tokenPrices?.longContext || !!m.supportedContextTiers?.includes("long_context"),
      }));
    const models = this.modelCache;
    const settings = cliSettings();
    const wanted = process.env.SWITCHYARD_MODEL ?? settings.model;
    const model = models.find((m) => m.id === wanted) ?? models[0];
    const defaults: Choice = model && {
      model: model.id,
      effort: fitEffort(model, settings.effortLevel),
      context: model.longContext && settings.contextTier === "long_context" ? "long_context" : undefined,
    };
    return { models, defaults };
  }

  async setModel(id: string, choice: Choice) {
    const l = this.need(id);
    if (!choice.model) return;
    this.store.updateSession(id, { model: choice.model, effort: choice.effort, context: choice.context });
    if (l.session) await l.session.setModel(choice.model, inference(choice));
    // A running turn reports the switch only at its next step; show the new choice straight away.
    Object.assign(l.t, { model: choice.model, effort: choice.effort, context: choice.context });
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /**
   * Renames a session the user didn't name when the conversation has moved on, using Copilot's own
   * naming model on the user's latest messages. Runs when the session goes idle, at most every 30
   * minutes and after a few new messages (`force` skips that), and adds nothing to the conversation.
   * The runtime's title_changed event then updates the list.
   */
  async refreshName(l: Live, force = false): Promise<{ name?: string; applied: boolean; reason?: string }> {
    const session = l.session;
    if (!session) return { applied: false, reason: "not running" };
    if (l.rec.named) return { applied: false, reason: "the user named it" };
    if (l.rec.remote) return { applied: false, reason: "a cloud session names itself" };
    if (this.leadEffort(l.rec.id)) return { applied: false, reason: "a lead goes by its effort's name" };
    const usersNow = userMessages(l.t.items).length;
    if (!force && !dueForNameCheck({ now: Date.now(), checkedAt: l.rec.nameCheckedAt, usersNow, usersAtCheck: l.rec.nameCheckedUsers })) return { applied: false, reason: "not due" };
    this.store.updateSession(l.rec.id, { nameCheckedAt: new Date().toISOString(), nameCheckedUsers: usersNow });
    const current = this.title(l);
    const text = namingText(l.t.items);
    if (!text) return { applied: false, reason: "no messages" };
    // Internal to the runtime: the CLI names new sessions with it.
    const r = await (session as any).internalRpc.name.generate({ userMessage: text });
    const name = sessionName(String(r?.value ?? "")) ?? "";
    if (!name) return { applied: false, reason: r?.message ?? `no name (${r?.kind})` };
    if (!nameDiffers(current, name)) return { name, applied: false, reason: "same subject" };
    const { applied } = await session.rpc.name.setAuto({ summary: name });
    if (applied) console.log(`switchyard: renamed "${current}" to "${name}"`);
    return { name, applied, ...(applied ? {} : { reason: "runtime kept its name" }) };
  }

  /**
   * Starts Copilot's PR watcher (the CLI's /pr auto) on a live session. The runtime then watches the
   * PR and starts a turn in the session when a check fails, a review lands or a conflict appears.
   * It's internal to the runtime, like name.generate, and agents can't start it.
   */
  async watchPr(id: string, url: string, goal: PrWatch["goal"] = "green"): Promise<PrWatch> {
    const l = this.need(id);
    const m = url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
    if (!m) throw new Error("not a pull request URL");
    this.store.updateSession(id, { prWatch: { url, goal, state: "observing" } });
    // One still queued for memory starts it when it attaches.
    if (!l.session) return l.rec.prWatch!;
    try {
      await (l.session as any).internalRpc.prAuto.start({ owner: m[1], repo: m[2], number: Number(m[3]), goal, instructions: WATCH_INSTRUCTIONS });
    } catch (e: any) {
      this.store.updateSession(id, { prWatch: { url, goal, state: "stopped", summary: `couldn't start: ${e.message}` } });
      this.broadcast({ type: "session", session: this.summary(l) });
      await this.send(id, `(Switchyard: Copilot's PR watcher couldn't start on ${url} (${e.message}), so nothing will wake you when it changes. Watch its checks and reviews yourself.)`, "after").catch(() => {});
      throw e;
    }
    return (await this.refreshPrWatch(l)) ?? l.rec.prWatch!;
  }

  async stopPrWatch(id: string): Promise<void> {
    const l = this.need(id);
    const w = l.rec.prWatch;
    if (!w) return;
    const r = l.session ? await (l.session as any).internalRpc.prAuto.stop().catch(() => undefined) : undefined;
    this.store.updateSession(id, { prWatch: { ...w, ...prWatchFields(r?.status), state: "stopped" } });
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /** Reads the watcher's state into the session's summary, tells the session when it's green or stuck, and stops it once the PR is done. */
  private async refreshPrWatch(l: Live): Promise<PrWatch | undefined> {
    const prev = l.rec.prWatch;
    if (!l.session || !prev) return prev;
    const r = await (l.session as any).internalRpc.prAuto.status();
    const w: PrWatch = { ...prev, ...prWatchFields(r) };
    if (JSON.stringify(w) === JSON.stringify(l.rec.prWatch)) return w;
    this.store.updateSession(l.rec.id, { prWatch: w });
    this.broadcast({ type: "session", session: this.summary(l) });
    if (w.state === "blocked" || w.state === "complete") {
      // Merged or closed by the session or by hand: nothing left to watch or say.
      if ((await describe(w.url, true)).done) return this.stopPrWatch(l.rec.id).then(() => l.rec.prWatch);
      // The watcher is finished once green, so rewatchGreenPrs needs a starting point to notice what lands after.
      if (w.state === "complete") {
        const pulse = (await prPulses([w.url]).catch(() => undefined))?.get(w.url);
        if (pulse && l.rec.prWatch?.state === "complete") this.store.updateSession(l.rec.id, { prWatch: { ...l.rec.prWatch, pulse } });
      }
      const note = watchNote(prev.state, w);
      if (note && l.rec.prWatch?.state === w.state) await this.send(l.rec.id, note, "after").catch((e) => console.error(`switchyard: couldn't tell ${this.title(l)} about its PR watcher: ${e.message}`));
    }
    return w;
  }

  /**
   * Copilot's PR watcher stops for good once a PR is green, which can be before a requested review
   * posts (a repo with no CI is green at once). So while one sits green and unmerged, a new review,
   * comment or commit starts it again, and it wakes the session, resuming one that parked meanwhile.
   */
  private async rewatchGreenPrs(read = prPulses): Promise<void> {
    // One the user parked by hand stays parked.
    const green = [...this.live.values()].filter((l) => !l.rec.closedAt && (l.session || !l.rec.parkedByHand) && l.rec.prWatch?.state === "complete" && l.rec.prWatch.pulse);
    if (!green.length) return;
    const now = await read([...new Set(green.map((l) => l.rec.prWatch!.url))]);
    for (const l of green) {
      const w = l.rec.prWatch!;
      // Stopped or watched again while GitHub answered.
      if (l.rec.prWatch?.state !== "complete") continue;
      const pulse = now.get(w.url);
      if (!pulse || pulse === w.pulse) continue;
      if (!pulse.startsWith("OPEN ")) { await this.stopPrWatch(l.rec.id); continue; }
      console.log(`switchyard: ${w.url} changed after going green, so ${this.title(l)} watches it again`);
      await this.watchPr(l.rec.id, w.url, w.goal).catch(() => {});
      // A parked one starts the watcher as it attaches.
      if (!l.session) await this.resume(l.rec.id).catch((e) => console.error(`switchyard: couldn't resume ${this.title(l)} for its PR: ${e.message}`));
    }
  }

  /** A resumed session loses its watcher, so this starts it again where the last one stood. */
  private async keepPrWatch(l: Live): Promise<void> {
    const w = l.rec.prWatch;
    if (!l.session || !w) return;
    const r = await (l.session as any).internalRpc.prAuto.status();
    if (r?.active && r.state !== "complete") { await this.refreshPrWatch(l); return; }
    if ((await describe(w.url, true)).done) return this.stopPrWatch(l.rec.id);
    await this.watchPr(l.rec.id, w.url, w.goal);
  }

  async checkName(id: string) {
    return this.refreshName(this.need(id), true);
  }

  /** `toAgent` false shows the name in Switchyard only, for text the agent shouldn't read as the user's. */
  rename(id: string, title: string, toAgent = true) {
    const l = this.need(id);
    if (toAgent) title = sessionName(title) ?? title;
    if (!toAgent) {
      this.store.updateSession(id, { display: title });
      this.broadcast({ type: "session", session: this.summary(l) });
      return;
    }
    this.store.updateSession(id, { title, named: true, display: undefined });
    // Tell Copilot too, so the agent's rename_session reports the user's name is kept.
    l.session?.rpc.name.set({ name: title }).catch(() => {});
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /**
   * Files a session under another effort. A live one starts working in the new effort's folder
   * straight away, unless it was started in a folder of its own, which it keeps. `betweenTurns` says
   * its main agent just ended a model turn, so it can move while it runs.
   */
  async move(id: string, effortId: string, { betweenTurns = false } = {}) {
    const l = this.need(id);
    const effort = this.store.effort(effortId);
    if (!effort) throw new Error(`no effort ${effortId}`);
    if (effortId === l.rec.effortId) return;
    if (this.onlyAsking(l)) await this.cutQuestion(l, `is waiting on a question; moving it to ${effort.name} to ask again there`, "move");
    const blocked = moveBlocked({ starting: !!l.starting, status: l.t.status, pending: l.pending.size, subagents: l.t.subagents.size, outbox: l.outbox.length }, betweenTurns);
    if (blocked) throw new Error(blocked);
    if (!l.rec.cwd && !statSync(effort.dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${effort.name}'s folder ${effort.dir} is missing`);
    // A runtime that can't move it parks it instead, and it resumes in the new folder.
    if (l.session && !l.rec.cwd) await l.session.rpc.metadata.setWorkingDirectory({ workingDirectory: effort.dir }).catch(() => this.park(id));
    // A live session's system note still describes the old effort, so its next message says it moved.
    const old = this.store.effort(l.rec.effortId);
    const from = old?.name ?? l.rec.effortId;
    if (old && isArea(old) && tracksGoals(effort) && this.store.decisions.follow(id, effortId)) {
      this.broadcast({ type: "decisions", effortId: old.id });
      this.broadcast({ type: "decisions", effortId });
    }
    this.store.updateSession(id, { effortId, effortSeenAt: new Date().toISOString(), movedFrom: from });
    const adopter = adopterAfterMove(this.store.session(id)!, this.store.sessions(), this.leadOf(effort), (x) => !!this.leadEffort(x));
    if (adopter !== l.rec.adoptedBy) this.store.updateSession(id, { adoptedBy: adopter });
    this.metrics.retag(id, effortId);
    if (l.session) await this.manage(l, l.session).catch(() => this.park(id).catch(() => {}));
    if (l.reask && !l.session) await this.resume(id).catch((e) => console.error(`switchyard: couldn't resume ${this.title(l)} to ask again: ${e.message}`));
    this.askAgain(l);
  }

  /** Moves a session now or, while it's working, once its current model turn ends. */
  async moveSoon(id: string, effortId: string) {
    const l = this.need(id);
    if (!this.store.effort(effortId)) throw new Error(`no effort ${effortId}`);
    if (effortId === l.rec.effortId || l.t.status !== "running" || l.pending.size) return this.move(id, effortId);
    this.store.updateSession(id, { fileTo: effortId });
  }

  externalSessions() {
    return this.externals;
  }

  /** Moves a closed terminal session into switchyard, under an effort. */
  adopt(id: string, effortId: string) {
    const ext = this.scanner.get(id);
    if (ext?.live) throw new Error("that session is still open in a terminal; close it there first");
    if (!this.store.effort(effortId)) throw new Error(`no effort ${effortId}`);
    const rec = this.store.addSession({ id, effortId, title: ext?.title });
    const l = this.entry(rec);
    this.externals = this.externals.filter((e) => e.id !== id);
    this.broadcast({ type: "external", sessions: this.externals });
    this.broadcast({ type: "session", session: this.summary(l) });
    return this.summary(l);
  }

  private async scanExternal(): Promise<void> {
    const was = this.scanner.elsewhere;
    const before = JSON.stringify([...was]);
    const found = await this.scanner.scan(new Set(this.live.keys()));
    // A session handed back from a terminal reloads, to show the turns it ran there.
    for (const id of was.keys()) {
      const l = this.live.get(id);
      if (this.scanner.elsewhere.has(id) || !l || l.session) continue;
      this.unload(l);
      this.broadcast({ type: "reset", sessionId: id });
    }
    if (JSON.stringify([...this.scanner.elsewhere]) !== before) {
      for (const l of this.live.values()) this.broadcast({ type: "session", session: this.summary(l) });
    }
    // Compare resolved paths: a terminal records its real folder (/private/tmp, ~/src) even when
    // it was started through a symlink (/tmp, ~/Documents/repos).
    const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
    const efforts = this.store.efforts().map((f) => ({ id: f.id, dir: real(f.dir) }));
    const next = found.map((e) => {
      const cwd = real(e.cwd);
      return { ...e, effortId: efforts.find((f) => cwd === f.dir || cwd.startsWith(`${f.dir}/`))?.id };
    });
    if (JSON.stringify(next) === JSON.stringify(this.externals)) return;
    this.externals = next;
    this.broadcast({ type: "external", sessions: next });
  }

  /**
   * With `keepRuntime`, the broker just lets go: the runtime host keeps every session running,
   * questions still open included, for the next broker to attach to. Otherwise the runtime stops too.
   */
  async stop(keepRuntime = false): Promise<void> {
    clearInterval(this.parkTimer);
    clearInterval(this.healthTimer);
    clearInterval(this.madeTimer);
    clearInterval(this.prTimer);
    clearInterval(this.watchTimer);
    clearInterval(this.sleepTimer);
    clearInterval(this.drainTimer);
    clearTimeout(this.scanTimer);
    for (const l of this.live.values()) { clearTimeout(l.checkBackTimer); clearTimeout(l.waitTimer); l.todosRetry?.(); }
    this.setup.stop();
    // Marked only now, so a session this broker opened while it was stopping is counted too.
    if (this.handingOver) for (const l of this.live.values()) if (l.session && !l.rec.closedAt) this.store.updateSession(l.rec.id, { attached: true, onOldRuntime: l.onOld?.host.pid ?? this.host?.pid });
    if (keepRuntime) return;
    for (const l of this.live.values()) for (const p of l.pending.values()) p.resolve(cancelled(p));
    await Promise.race([this.client?.stop().catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]);
    if (this.host) await stopHost(this.host);
    if (this.nextHost) await stopHost(this.nextHost);
    // An older host with a detached command running stays for the next broker, which takes it over.
    for (const old of [...this.olds]) if (old.host.sparesDetached || !(await detachedUnder(old.host.pid)).length) await this.retireOld(old);
  }

  /**
   * Work a broker restart would drop even though the runtime keeps running: sessions being created
   * or resumed, and messages on their way to the runtime.
   */
  inFlight(): string[] {
    return [...this.live.values()]
      // A new session waiting for memory keeps its first message and pictures on disk, so a restart needn't wait for it.
      .filter((l) => (l.starting && !(l.rec.queuedStart && this.resources.heldFor(l.rec.id))) || (l.sending > 0 && Date.now() - (l.sendingSince ?? 0) < STUCK_SEND_MS))
      .map((l) => this.title(l))
      .concat(this.creating);
  }

  /**
   * Sessions a restart would interrupt: being created or resumed, working, holding a question open, with messages
   * still to deliver, or with a sub-agent that finished in the last QUIET_MS. That last one covers the
   * gap after a background sub-agent finishes, when the session briefly looks idle before it takes in
   * the result.
   */
  busy(): string[] {
    return [...this.live.values()]
      .filter((l) => l.starting || l.session && (["running", "starting", "waiting"].includes(l.t.status) || l.pending.size > 0 || l.t.subagents.size > 0 || l.outbox.length > 0 || l.turnPending
        || Date.now() - (l.subagentEndedAt ?? 0) < QUIET_MS))
      .map((l) => this.title(l))
      .concat(this.creating);
  }

  summaries() {
    const tops = this.tops();
    return [...this.live.values()].map((l) => this.summary(l, tops));
  }

  /** What new sessions load: plugins, MCP servers and skills. */
  async installed(): Promise<Installed> {
    return installed((await this.runtime()).rpc, cliSettings().skillDirectories ?? []);
  }

  async catalog(query: string, kind?: string, category?: string) {
    return search((await this.runtime()).rpc, query, kind, category);
  }

  /** Switches a plugin on or off for new sessions; sessions already running keep what they loaded. */
  async setPlugin(name: string, enabled: boolean): Promise<void> {
    await (await this.runtime()).rpc.plugins[enabled ? "enable" : "disable"]({ names: [name], workingDirectory: SRC });
  }

  summaryOf(id: string) {
    const l = this.live.get(id);
    return l && this.summary(l);
  }

  reopenedByHand(id: string): boolean {
    return !!this.live.get(id)?.rec.reopenedByHand;
  }

  modeOf(id: string): AgentMode | undefined {
    return this.live.get(id)?.mode;
  }

  /** When the session last went idle or was sent something, in ms; a restart starts it again from then. */
  /** Unknown while the session is being resumed or attached again, since its history may not be read yet. */
  idleSince(id: string): number | undefined {
    const l = this.live.get(id);
    return !l || l.starting || (l.rec.attached && !l.session) ? undefined : l.idleSince;
  }

  /**
   * A read-only view polls this, so it passes back the `rev` it has and gets `{ same: true }` while
   * the session hasn't changed.
   */
  async items(id: string, since?: string) {
    if (!this.live.has(id) && this.scanner.get(id)) {
      const { t, rev } = await this.replays.get(eventsFile(id));
      return rev === since ? { same: true } : { items: t.items, pending: [], readOnly: true, rev };
    }
    const l = this.need(id);
    const before = l.loaded;
    await this.loadHistory(l);
    // History is where a parked session's model shows up, so the header and picker need the update.
    if (!before) this.broadcast({ type: "session", session: this.summary(l) });
    return { items: l.t.items, pending: [...l.pending.values()].map(view), status: l.t.status };
  }

  /** The reply a session's last turn ended on, whole: what a lead passes on to the user. */
  async reply(id: string) {
    const items = this.live.has(id) ? (await this.loadHistory(this.need(id)), this.need(id).t.items) : (await this.replays.get(eventsFile(id))).t.items;
    return { text: lastReply(items, this.live.get(id)?.turnSince) ?? "", status: this.live.get(id)?.t.status };
  }

  /** A sub-agent's own transcript: what it read, ran and said. */
  async agentItems(id: string, agentId: string) {
    const t = this.live.has(id) ? (await this.loadHistory(this.need(id)), this.need(id).t) : (await this.replays.get(eventsFile(id))).t;
    const sub = t.agents.get(agentId);
    if (!sub) throw new Error("no such sub-agent");
    return { items: sub.items, pending: [], readOnly: true, status: sub.status };
  }

  async create(effortId: string, opts: CreateOptions = {}) {
    opts = { ...opts, name: sessionName(opts.name) };
    const effort = this.store.effort(effortId);
    if (!effort) throw new Error(`no effort ${effortId}`);
    const label = `new session in ${effort.name}`;
    this.creating.push(label);
    try { return await this.createIn(effort, opts, label); } finally { this.creating.splice(this.creating.indexOf(label), 1); }
  }

  private async createIn(effort: Effort, opts: CreateOptions, label: string) {
    if (opts.cloud) return this.createCloud(effort, { ...opts, cloud: opts.cloud });
    // Only a session the user started files itself; one a session or an automation started belongs where it was put.
    const unfiled = !opts.parentId && !opts.startedBy && !opts.automation && !opts.lead && effort.id !== DEFAULT_EFFORT;
    // A session the runtime asked for, or a command, needs the session before this returns.
    if (this.resources.wouldHold() && !opts.sessionId && !opts.command && (opts.prompt || opts.images?.length)) return this.createQueued(effort, opts, unfiled);
    await this.resources.admit(label);
    const sub = this.subscription();
    const session = await (await this.runtime()).createSession({
      ...this.config(opts.cwd ?? effort.dir, sub.onEvent, undefined, { effort, automation: !!opts.automation, sessionId: opts.sessionId, creator: opts.parentId ?? opts.startedBy, unfiled }),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.model || opts.effort || opts.context ? { inference: inference(opts) } : {}),
    });
    const cwd = opts.cwd && opts.cwd !== effort.dir ? opts.cwd : undefined;
    const rec = this.store.addSession({ id: session.sessionId, effortId: effort.id, parentId: opts.parentId, ...(opts.startedBy ? { startedBy: opts.startedBy } : {}), ...(opts.startedIn ? { startedIn: opts.startedIn } : {}), cwd, ...(opts.automation ? { automation: opts.automation } : {}), ...(unfiled ? { unfiled } : {}), title: opts.name, model: opts.model, effort: opts.effort, context: opts.context });
    const l = this.entry(rec);
    l.loaded = true;
    // Plugin extensions ask to launch as the session starts, so its mode must be known before then.
    if (opts.agentMode) l.mode = opts.agentMode;
    sub.bind(l);
    await this.attach(l, session);
    if (opts.prompt || opts.images?.length) await this.send(rec.id, opts.prompt ?? "", "after", opts.agentMode, opts.images);
    if (opts.command) return { ...this.summary(l), result: await this.firstCommand(rec.id, opts.command, opts.agentMode) };
    return this.summary(l);
  }

  /**
   * Lists the session straight away while memory is tight, and starts it the way a parked one
   * resumes once the memory queue lets it through, so whoever asked for it isn't kept waiting.
   */
  private createQueued(effort: Effort, opts: CreateOptions, unfiled: boolean) {
    const rec = this.store.addSession({ id: randomUUID(), effortId: effort.id, parentId: opts.parentId, ...(opts.startedBy ? { startedBy: opts.startedBy } : {}), ...(opts.startedIn ? { startedIn: opts.startedIn } : {}), cwd: opts.cwd && opts.cwd !== effort.dir ? opts.cwd : undefined, ...(opts.automation ? { automation: opts.automation } : {}), ...(unfiled ? { unfiled } : {}), title: opts.name, ...(opts.name ? { named: true } : {}), model: opts.model, effort: opts.effort, context: opts.context });
    const l = this.entry(rec);
    l.loaded = true;
    if (opts.agentMode) l.mode = opts.agentMode;
    if (opts.prompt) l.t.firstPrompt = opts.prompt.slice(0, 120);
    if (opts.images?.length) keepPictures(rec.id, opts.images);
    this.store.updateSession(rec.id, { queuedStart: { prompt: opts.prompt ?? "", ...(opts.agentMode ? { agentMode: opts.agentMode } : {}), ...(opts.images?.length ? { pictures: true } : {}) } });
    this.startQueued(l, opts.images);
    return this.summary(l);
  }

  /** Sends a queued session its first message, which waits for memory, and drops the copy on disk once it's sent or can't be. */
  private startQueued(l: Live, images?: Image[]): void {
    const { prompt, agentMode, pictures } = l.rec.queuedStart!;
    if (!images && pictures) images = keptPictures(l.rec.id);
    // Starting already, so nothing that polls it takes it for a finished one meanwhile.
    this.setStatus(l, "starting");
    this.send(l.rec.id, prompt, "after", agentMode as AgentMode | undefined, images).catch((e) => {
      // Closed by the user before it started: nothing went wrong.
      if (e instanceof Cancelled && l.rec.closedAt) return;
      const why = e instanceof Cancelled ? "it was stopped before it started" : `it couldn't start: ${e.message}`;
      console.error(`switchyard: ${this.title(l)} didn't start: ${why}`);
      // Whoever asked was told it started, so the session and its creator hear that it didn't,
      // with the message that never reached it.
      const message = `This session never ran, since ${why}. Its first message wasn't sent:\n\n${prompt}`;
      this.onEvent(l, { type: "session.error", id: `start-${l.rec.id}`, timestamp: new Date().toISOString(), data: { message } });
      this.tellCreator(l, `(Switchyard: "${this.title(l)}" (${l.rec.id}), which you started, never ran, since ${why}. Start it again if it's still needed.)`);
    }).finally(() => { this.store.updateSession(l.rec.id, { queuedStart: undefined }); dropPictures(l.rec.id); });
  }

  /** Waits for memory to start or resume `l`, showing it as queued on its row meanwhile. */
  private async admit(l: Live, label: string, signal: AbortSignal): Promise<void> {
    const admitted = this.resources.admit(label, { sessionId: l.rec.id, signal, onLongWait: () => this.tellCreator(l, longWaitNote(this.title(l), l.rec.id, this.resources.current)) });
    if (!this.resources.heldFor(l.rec.id)) return admitted;
    this.broadcast({ type: "session", session: this.summary(l) });
    try { await admitted; } finally { this.broadcast({ type: "session", session: this.summary(l) }); }
  }

  /**
   * Starts a session in a Copilot cloud sandbox on a repository. The sandbox takes from a few
   * seconds to a couple of minutes to come up, so the session is listed as starting straight away
   * and its first message goes once it's ready.
   */
  private async createCloud(effort: Effort, opts: CreateOptions & { cloud: string }) {
    const id = randomUUID();
    // It gets no system note here, so the epoch makes its first message carry the effort's goal and decisions.
    const model = opts.model ?? (await this.models().catch(() => undefined))?.defaults?.model;
    const rec = this.store.addSession({ id, effortId: effort.id, parentId: opts.parentId, ...(opts.startedBy ? { startedBy: opts.startedBy } : {}), title: opts.name, ...(opts.name ? { named: true } : {}), model, remote: { repo: opts.cloud }, effortSeenAt: new Date(0).toISOString() });
    const l = this.entry(rec);
    l.loaded = true;
    if (opts.agentMode) l.mode = opts.agentMode;
    if (opts.prompt) l.t.firstPrompt = opts.prompt.slice(0, 120);
    this.setStatus(l, "starting");
    const gen = l.gen;
    l.starting = (async () => {
      const sub = this.subscription();
      const session = await startCloud(await this.runtime(), {
        sessionId: id, repo: opts.cloud, model, handlers: this.remoteHandlers(sub.onEvent),
        onInfo: (info) => this.store.updateSession(id, { remote: { ...l.rec.remote, ...info } }),
      });
      this.store.updateSession(id, { remote: { ...l.rec.remote, ...session.info } });
      // Closed while the sandbox came up: closing deletes it. Stopped: it stays, without its first message.
      if (l.gen !== gen && l.rec.closedAt) {
        await this.endRemote(l, session);
        throw new Cancelled();
      }
      sub.bind(l);
      await this.attach(l, session as unknown as CopilotSession);
      this.broadcast({ type: "session", session: this.summary(l) });
      if (l.gen !== gen) throw new Cancelled();
    })().finally(() => { l.starting = undefined; });
    l.starting.then(
      () => (opts.prompt ? this.send(id, opts.prompt, "after", opts.agentMode) : undefined),
      (e) => {
        if (e instanceof Cancelled) return;
        console.error(`switchyard: couldn't start a cloud session on ${opts.cloud}: ${e.message}`);
        this.onEvent(l, { type: "session.error", id: `cloud-start-${id}`, timestamp: new Date().toISOString(), data: { message: `Couldn't start a cloud session on ${opts.cloud}: ${e.message}` } });
      },
    ).catch((e) => console.error(`switchyard: the cloud session on ${opts.cloud} didn't take its first message: ${e.message}`));
    return this.summary(l);
  }

  /** The hub's answers to a cloud session's questions and tool approvals: the same ones a local session gets. */
  private remoteHandlers(onEvent: (e: any) => void): RemoteHandlers {
    const c = this.config(SRC, onEvent);
    return { onEvent, onUserInput: c.interaction.onUserInputRequest, onExitPlan: c.interaction.onExitPlanModeRequest, onPermission: c.permissions.onRequest as any };
  }

  async send(id: string, prompt: string, delivery: Delivery = "next", agentMode: AgentMode = "autopilot", images: Image[] = [], display?: string) {
    const l = this.need(id);
    if (l.rec.remote?.endedAt) throw new Error("this cloud session was closed, which deleted its sandbox; start a new one");
    const sent: Sent = { text: display ?? prompt, prompt };
    const busy = l.t.status === "running" || l.t.status === "starting";
    this.reopen(id);
    if (l.rec.unread) this.seen(id);
    l.idleSince = Date.now();
    const gen = l.gen;
    await this.loadHistory(l);
    // A session's first message is its task, unless it already had one (in switchyard or, for an
    // adopted session, in a terminal).
    const first = !this.metrics.hasTask(id) && !l.t.items.some((i) => i.kind === "user");
    // A send cancelled by Stop or Close fails, so the composer keeps the message and a Choices pick stays unpicked.
    // Set before a parked session resumes, so what its extensions ask at start follows this message's mode.
    const before = l.mode;
    l.mode = agentMode;
    const session = await this.ensureLive(l, gen).catch((e) => { l.mode = before; throw e; });
    this.record(l, first ? "task" : busy ? (delivery === "next" ? "steer" : "queued") : "followup", display ?? prompt);
    // An automation run's first message is Switchyard's; every other one comes from the user.
    const now = new Date().toISOString();
    const byUser = !(first && l.rec.automation);
    if (byUser) this.finishedQuietly.delete(id);
    if (byUser) this.keepSharedDocs(l, prompt);
    this.store.updateSession(id, { lastActiveAt: now, ...(byUser ? { userAt: now } : {}) });
    const attachments = images.map((i) => ({ type: "blob" as const, data: i.data, mimeType: i.mimeType, displayName: i.name }));
    // The system note's ask to name the session gets skipped on quick questions, so the message itself asks.
    const renamed = withRenameNudge(prompt, { first, userNamed: l.rec.named || !!this.leadEffort(id), name: l.rec.title, firstPrompt: l.t.firstPrompt, forkName: l.rec.forkName });
    const changes = this.effortChanges(l);
    const noteFor = l.rec.effortId;
    const extra = [first && l.rec.unfiled && !l.rec.topic ? TOPIC_NUDGE : "", changes?.note ?? ""].filter(Boolean);
    const nudged = extra.length ? [renamed ?? prompt, ...extra].join("\n\n") : renamed;
    if (nudged) sent.prompt = nudged;
    const shown = display ?? (nudged ? prompt : undefined);
    // "immediate" reaches the agent at its next step without stopping it; "enqueue" waits for the run to end.
    const message = { prompt: nudged ?? prompt, mode: delivery === "next" ? "immediate" as const : "enqueue" as const, agentMode, ...(shown ? { displayPrompt: shown } : {}), ...(attachments.length ? { attachments } : {}) };
    const deliver = async (to: CopilotSession) => {
      l.turnPending = true;
      if (!l.sent.includes(sent)) l.sent.push(sent);
      if (l.sending++ === 0) l.sendingSince = Date.now();
      try {
        return await to.send(message);
      } catch (e) {
        l.turnPending = false;
        l.sent = l.sent.filter((s) => s !== sent);
        throw e;
      } finally {
        l.sending--;
      }
    };
    // A send cut off by a runtime crash goes again once the session resumes in the new runtime.
    const messageId = await acrossRecovery(
      async (retry) => deliver(retry ? await this.ensureLive(l, gen) : session),
      async () => (await this.recoverIfGone()) || l.session !== session,
    );
    sent.messageId = messageId;
    // Only once it's delivered: a send that fails keeps the changes for the next one. A move that
    // landed while this was on its way leaves its own note for the next message.
    if (changes && this.store.session(id)?.effortId === noteFor) this.store.updateSession(id, { effortSeenAt: changes.at, movedFrom: undefined });
    if (images.length) l.queuedImages.set(messageId, images);
    await this.refreshOutbox(l);
  }

  /**
   * Runs a command the user typed after `!` in the session's folder, the way the CLI's shell mode
   * does: the runtime runs it and records it in the session's history, with no model call.
   */
  async shell(id: string, command: string): Promise<ShellResult> {
    const l = this.need(id);
    this.localOnly(l, "Shell commands");
    if (!command.trim()) throw new Error("Type a command after the !");
    l.idleSince = Date.now();
    const session = await this.ensureLive(l);
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), SHELL_TIMEOUT_MS); });
    try {
      const run = session.rpc.shell.executeUserRequested({ requestId, command });
      run.catch(() => {});
      const r = await Promise.race([run, timedOut]);
      if (r === "timeout") {
        await session.rpc.shell.cancelUserRequested({ requestId }).catch(() => {});
        return { timedOut: true, output: "", exitCode: null };
      }
      return { output: r.output ?? "", exitCode: r.exitCode ?? null, ...(r.error ? { error: r.error } : {}) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Re-reads what the runtime still holds for this session; it, not switchyard, knows what's delivered. */
  private async refreshOutbox(l: Live): Promise<void> {
    const known = [...l.queuedImages.keys()];
    const q: any = l.session ? await l.session.rpc.queue.pendingItems().catch(() => undefined) : {};
    const read = fromQueue(q ?? {}, l.sent);
    // Images are kept only while their message is waiting, so taking it back keeps them. One can
    // land before send() returns its id, so this, not the user.message event, is what lets go of
    // it. Entries added during the read weren't in it, so they stay.
    if (q) {
      const waiting = new Set([...(q.items ?? []).map((i: any) => i.messageId), ...read.map((o) => o.messageId)]);
      for (const id of known) if (!waiting.has(id)) l.queuedImages.delete(id);
    }
    // Once nothing is waiting, every send time is spent.
    if (q && !read.length && !l.sending) l.sent = [];
    const { outbox: next, landed } = withoutLanded(read, l.landed);
    l.landed = landed;
    if (JSON.stringify(next) === JSON.stringify(l.outbox)) return;
    l.outbox = next;
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /** Slash commands this session offers (built-ins and skills), for the composer's hints. */
  async commands(id: string): Promise<Command[]> {
    const l = this.need(id);
    if (l.rec.remote) return [];
    const session = await this.ensureLive(l);
    const { commands } = await session.rpc.commands.list({ includeBuiltins: true, includeSkills: true, includeClientCommands: true });
    const list = commands.map((c: any) => ({ name: c.name, aliases: c.aliases ?? [], description: c.description, kind: c.kind, hint: c.input?.hint, choices: c.input?.choices ?? [], duringRun: c.allowDuringAgentExecution }));
    const dir = this.store.effort(l.rec.effortId)?.dir;
    if (dir && JSON.stringify(this.commandCache[dir]) !== JSON.stringify(list)) {
      this.commandCache[dir] = list;
      try { writeFileSync(COMMANDS_FILE, JSON.stringify(this.commandCache)); } catch {}
    }
    return list;
  }

  /**
   * Slash commands for a session not started yet. The runtime only lists them for a live session,
   * so this borrows: the list last seen in the effort's folder, a live session here, then any.
   * It never starts a runtime just to ask.
   */
  async effortCommands(effortId: string): Promise<Command[]> {
    const dir = this.store.effort(effortId)?.dir;
    if (dir && this.commandCache[dir]) return this.commandCache[dir];
    const live = [...this.live.values()].filter((l) => l.session && !l.rec.remote);
    const donor = live.find((l) => l.rec.effortId === effortId) ?? live[0];
    if (donor) return this.commands(donor.rec.id).catch(() => []);
    return Object.values(this.commandCache)[0] ?? [];
  }

  /**
   * Runs a slash command. Results the transcript can't show by itself (text, a choice of
   * subcommands) come back for the composer to display; a prompt it produces is sent like a message.
   */
  async command(id: string, name: string, input: string, agentMode: AgentMode = "autopilot") {
    this.localOnly(this.need(id), "Slash commands");
    if (!/^(every|after|loop)$/i.test(name)) return this.runCommand(id, name, input, agentMode);
    try { return await this.runCommand(id, name, input, agentMode); } finally { this.refreshSchedules(this.need(id)).catch(() => {}); }
  }

  private async runCommand(id: string, name: string, input: string, agentMode: AgentMode) {
    const l = this.need(id);
    l.idleSince = Date.now();
    const session = await this.ensureLive(l);
    // The CLI answers a bare /model with its own picker, which can't show here.
    if (/^models?$/i.test(name) && !input.trim()) return { kind: "text", text: "Pick a model with the model button under the message box, or type /model <name>." };
    // The runtime's /model switches without telling Switchyard, so a known id switches here instead.
    if (/^models?$/i.test(name)) {
      const [want, effort] = input.trim().split(/\s+/);
      const m = (await this.models()).models.find((x) => x.id.toLowerCase() === want.toLowerCase());
      if (m) {
        await this.setModel(id, { model: m.id, effort: fitEffort(m, effort ?? l.t.effort), context: m.longContext ? l.t.context : undefined });
        return { kind: "text", text: `Model set to ${m.name}.` };
      }
    }
    // The CLI manages /every and /after schedules in a dialog that can't show here, so the bare
    // commands list them as "stop <id>" choices and Switchyard stops the one picked.
    if (/^(every|after|loop)$/i.test(name)) {
      const stop = input.trim().match(/^stop\s+#?(\d+)$/i);
      if (stop) {
        const { entry } = await session.rpc.schedule.stop({ id: Number(stop[1]) });
        return { kind: "text", text: entry ? `Stopped schedule #${entry.id}: ${scheduleLabel(entry)}` : `This session has no schedule #${stop[1]}.` };
      }
      if (!input.trim()) {
        const { entries } = await session.rpc.schedule.list();
        if (!entries.length) return { kind: "text", text: "This session has no scheduled prompts." };
        return { kind: "choose", command: name, title: "Scheduled prompts in this session. Pick one to stop it.", options: entries.map((e) => ({ name: `stop ${e.id}`, description: scheduleLabel(e) })) };
      }
    }
    const r: any = await session.rpc.commands.invoke({ name, input, origin: "user" } as any);
    switch (r.kind) {
      case "agent-prompt":
        await this.send(id, r.prompt, "next", ["interactive", "plan", "autopilot"].includes(r.mode) ? r.mode : agentMode, [], r.displayPrompt || `/${name}${input ? ` ${input}` : ""}`);
        return { kind: "sent", text: r.notice };
      case "set-model":
        await this.setModel(id, { model: r.model, effort: r.reasoningEffort ?? l.t.effort, context: l.t.context });
        return { kind: "text", text: r.warning ?? `Model set to ${r.model}.` };
      case "text": return { kind: "text", text: r.text, markdown: !!r.markdown };
      case "completed": return { kind: "text", text: r.message ?? `/${name} done.` };
      case "add-timeline-entry": return { kind: "text", text: r.entry?.text ?? "", prefill: r.prefillInput };
      case "select-subcommand": return { kind: "choose", command: r.command, title: r.title, options: r.options };
      case "show-dialog": return { kind: "text", text: /model/i.test(r.dialog?.kind ?? "") ? "Use the model button under the message box." : `/${name} opens a dialog Switchyard can't show (${r.dialog?.kind ?? "unknown"}). Try it in a terminal.` };
      default: return { kind: "text", text: `/${name} ran, but Switchyard can't show its result (${r.kind}). Try it in a terminal.` };
    }
  }

  /**
   * A new session's first input was a slash command, picked from a borrowed list. If this
   * session doesn't have it after all, the text goes in as its first message, as the CLI would.
   */
  private async firstCommand(id: string, { name, input }: { name: string; input: string }, agentMode?: AgentMode) {
    const w = name.toLowerCase();
    const known = (await this.commands(id).catch(() => [])).some((c) => [c.name, ...c.aliases].some((n) => n.toLowerCase() === w));
    if (!known) { await this.send(id, `/${name}${input ? ` ${input}` : ""}`, "after", agentMode); return null; }
    try { return await this.command(id, name, input, agentMode); }
    catch (e: any) { return { kind: "text", text: String(e?.message ?? e).replace(/^Request \S+ failed with message: /, ""), error: true }; }
  }

  /** One image attached to one of your messages, for the transcript to show. */
  /** Closes one of a session's canvases; the runtime's canvas.closed event updates the list. */
  async closeCanvas(id: string, instanceId: string): Promise<void> {
    const l = this.need(id);
    // The runtime keeps the record of what's open, so a parked session resumes to close it.
    await (await this.ensureLive(l)).rpc.canvas.close({ instanceId });
  }

  /** Opens a closed canvas again, in the runtime too, so the agent can keep working with it. */
  async reopenCanvas(id: string, instanceId: string): Promise<void> {
    const l = this.need(id);
    await this.loadHistory(l);
    const c = l.t.canvases[instanceId];
    if (!c?.canvasId) throw new Error("no such canvas");
    const session = await this.ensureLive(l);
    // The runtime checks open input against the canvas's schema, so Switchyard's own canvases resend
    // what they show. Other providers get no input and decide for themselves.
    const own = c.extensionId === "switchyard";
    const board = own && c.canvasId === "choices" ? this.choices.board(id, instanceId) : undefined;
    const page = own && c.canvasId === "page" ? this.pages.page(id, instanceId) : undefined;
    const input = board ? { title: board.title, question: board.question, previewSizes: board.previewSizes, multiple: board.multiple, options: board.options, reopen: true }
      : page ? { title: page.title, blocks: page.blocks, reopen: true } : undefined;
    await session.rpc.canvas.open({ extensionId: c.extensionId, canvasId: c.canvasId, instanceId, ...(input ? { input: JSON.parse(JSON.stringify(input)) } : {}) });
  }

  async image(id: string, itemId: string, n: number): Promise<{ mimeType: string; data: string } | undefined> {
    const l = this.live.get(id);
    if (l) await this.loadHistory(l);
    else if (!this.scanner.get(id)) throw new Error(`no session ${id}`);
    const ref = (l ? l.t : (await this.replays.get(eventsFile(id))).t).images.get(itemId)?.[n];
    if (!ref) return undefined;
    // A live message reaches the thread a moment before the runtime writes its picture to the log.
    for (let tries = l ? 15 : 1; tries > 0; tries--) {
      const img = await readImage(eventsFile(id), itemId, n, ref);
      if (img || tries === 1) return img;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** Everything the session's thread shows as text, its sub-agents' included, for checking which paths it names. */
  async texts(id: string): Promise<string[]> {
    const l = this.live.get(id);
    if (l) await this.loadHistory(l);
    else if (!this.scanner.get(id)) throw new Error(`no session ${id}`);
    const t = l ? l.t : (await this.replays.get(eventsFile(id))).t;
    const out: string[] = [];
    const add = (items: Item[]) => { for (const i of items) out.push(i.text ?? "", i.question ?? "", i.detail ?? ""); };
    add(t.items);
    for (const sub of t.agents.values()) add(sub.items);
    for (const p of l?.pending.values() ?? []) out.push(JSON.stringify(view(p)));
    return out.filter(Boolean);
  }

  /** Takes a queued message back out of the queue, returning its text so it can be edited and re-sent. */
  async unqueue(id: string, queueId: string): Promise<{ text: string; images: Image[] }> {
    const l = this.need(id);
    const session = this.running(l);
    const item = l.outbox.find((o) => o.id === queueId);
    const messageId = (await session.rpc.queue.pendingItems()).items.find((i: any) => i.id === queueId)?.messageId;
    const { removed } = await session.rpc.queue.removeAt({ id: queueId });
    await this.refreshOutbox(l);
    if (!removed) throw new Error("that message was already delivered");
    const images = (messageId && l.queuedImages.get(messageId)) || [];
    if (messageId) l.queuedImages.delete(messageId);
    return { text: item?.text ?? "", images };
  }

  /**
   * Withdraws a steer the agent hasn't started reading, returning its text and images so it can be
   * edited and sent again. The runtime refuses once the agent has it, so nothing is lost to a race.
   */
  async withdraw(id: string, messageId: string): Promise<{ text: string; images: Image[] }> {
    const l = this.need(id);
    const sent = l.sent.find((s) => s.messageId === messageId);
    if (!sent?.prompt) throw new Error("that message was already delivered");
    const { removed } = await this.running(l).rpc.queue.withdrawMessage({ messageId, expectedPrompt: sent.prompt });
    if (removed) l.sent = l.sent.filter((s) => s !== sent);
    await this.refreshOutbox(l);
    if (!removed) throw new Error("that message was already delivered");
    const images = l.queuedImages.get(messageId) ?? [];
    l.queuedImages.delete(messageId);
    return { text: sent.text, images };
  }

  /** Moves a queued message into the running turn, so the agent reads it at its next step. */
  async sendNow(id: string, queueId: string): Promise<void> {
    const l = this.need(id);
    const { steered } = await this.running(l).rpc.queue.sendNow({ id: queueId });
    await this.refreshOutbox(l);
    if (!steered) throw new Error("nothing is running, so it goes out on its own in a moment");
  }

  /**
   * Rewinds the conversation to just before one of your messages, returning that message so it can
   * be edited and sent again. Files the agent changed are left alone.
   */
  async rewind(id: string, eventId: string): Promise<{ text: string; images: Image[] }> {
    const l = this.need(id);
    this.localOnly(l, "Rewinding");
    if (["running", "starting", "waiting"].includes(l.t.status)) throw new Error("stop the session or let it finish before rewinding");
    await this.loadHistory(l);
    const text = l.t.byId.get(eventId)?.text ?? "";
    const images = await this.imagesOf(l, eventId);
    const r = await (await this.ensureLive(l)).rpc.history.rewind({ eventId, mode: "conversation" });
    if (r.outcome !== "success") throw new Error(`couldn't rewind: ${r.error ?? r.outcome}`);
    await l.loading?.catch(() => {});
    l.loaded = false;
    await this.loadHistory(l);
    this.broadcast({ type: "reset", sessionId: id });
    return { text, images };
  }

  /** The images one of your messages carried, named as when they were sent. */
  private async imagesOf(l: Live, itemId: string): Promise<Image[]> {
    const read = await Promise.all((l.t.images.get(itemId) ?? []).map(async (ref, n) => {
      const img = await readImage(eventsFile(l.rec.id), itemId, n, ref);
      return img && { name: ref.name ?? `image-${n + 1}.${ref.mimeType.split("/")[1] ?? "png"}`, ...img };
    }));
    return read.filter((i) => !!i);
  }

  /**
   * Starts a new session holding this one's conversation up to (not including) one of your
   * messages, returning that message so it can be edited and sent there. The original is untouched.
   */
  async fork(id: string, eventId: string): Promise<{ session: ReturnType<Hub["summary"]>; text: string; images: Image[] }> {
    const l = this.need(id);
    this.localOnly(l, "Forking");
    await this.loadHistory(l);
    const text = l.t.byId.get(eventId)?.text ?? "";
    const images = await this.imagesOf(l, eventId);
    const name = sessionName(`${l.rec.named && l.rec.title ? l.rec.title : this.title(l)} (fork)`)!;
    // Naming the fork in Copilot marks the name as the user's, so only do that when the parent's was.
    const named = l.rec.named;
    const { sessionId } = await (await this.runtime()).rpc.sessions.fork({ sessionId: id, toEventId: eventId, ...(named ? { name } : {}) });
    const rec = this.store.addSession({ id: sessionId, effortId: l.rec.effortId, title: name, named, ...(named ? {} : { forkName: name }), model: l.t.model ?? l.rec.model, effort: l.t.effort ?? l.rec.effort, context: l.t.context ?? l.rec.context });
    const f = this.entry(rec);
    this.broadcast({ type: "session", session: this.summary(f) });
    return { session: this.summary(f), text, images };
  }

  async abort(id: string) {
    const l = this.need(id);
    // Stopping a session that's still resuming cancels the resume and the message that started it.
    if (l.starting && !l.session) {
      l.gen++;
      l.stopStarting?.abort(new Cancelled());
      this.setStatus(l, "parked");
    }
    // An aborted turn won't wait for answers.
    this.dropPending(l, () => true);
    await l.session?.abort();
  }

  /** With `leaveDetached`, a detached command still running carries on without the session. */
  async park(id: string, byHand = false, leaveDetached = false) {
    const l = this.need(id);
    if (!l.session || l.starting) return;
    if (["running", "waiting"].includes(l.t.status) || l.pending.size || l.t.subagents.size || l.outbox.length || l.turnPending) throw new Error("session is busy; stop it first");
    // What disconnecting does to a shell still running is untested, so it waits for them.
    if (l.shells.length || (l.detached.length && !leaveDetached)) throw new Error(`a background command is still running (${[...l.shells, ...l.detached].join(", ")}); stop it or let it finish first`);
    const session = this.detach(l)!;
    await session.disconnect().catch(() => {});
    // A message sent while it disconnected may have resumed it already.
    if (l.session || l.starting) return;
    if (byHand) this.store.updateSession(id, { parkedByHand: true });
    this.setStatus(l, "parked");
    this.unload(l);
  }

  /** Closes a conversation with its helpers, so none of them stays behind as a conversation of its own. */
  async closeConversation(id: string) {
    const tops = this.tops();
    if (tops.get(id) !== id) throw new Error("that's not a top-level conversation");
    // Close is offered once it's finished, and a window can still show that after it started again.
    if (this.conversationOf(this.need(id), tops)?.live) throw new Error("it's working again, so it stays open");
    for (const [helper, top] of tops) if (top === id && helper !== id) await this.close(helper);
    await this.close(id);
  }

  /** Keeps a finished conversation in the list, or lets it fold into Done again. */
  keep(id: string, kept: boolean) {
    const l = this.need(id);
    this.store.updateSession(id, { kept: kept || undefined });
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /**
   * Closes a session, the way /exit ends one in the CLI: stops any run, parks it, and takes it out of
   * the session list. It stays on disk and in the finder, and a message reopens it.
   */
  async close(id: string) {
    const l = this.need(id);
    l.gen++;
    // Out of the list before the slow part (deleting a cloud sandbox takes seconds), so a second
    // click on × can't land on the row that moves up into its place.
    if (!l.rec.closedAt) {
      this.store.updateSession(id, { closedAt: new Date().toISOString() });
      this.broadcast({ type: "session", session: this.summary(l) });
    }
    l.stopStarting?.abort(new Cancelled());
    if (l.session && (l.t.status === "running" || l.t.subagents.size)) await l.session.abort().catch(() => {});
    this.dropPending(l, () => true, "parked");
    this.watches.removeSession(id);
    const led = this.leadEffort(id);
    if (led) this.broadcast({ type: "effort", effort: this.store.updateEffort(led.id, { leadId: undefined }) });
    this.releaseHeldFor(id, "its lead closed");
    if (l.session && watching(l.rec.prWatch)) await this.stopPrWatch(id).catch(() => {});
    const session = this.detach(l);
    this.setStatus(l, "parked");
    this.unload(l);
    // A cloud sandbox runs on GitHub's side until deleted, so closing the session deletes it.
    if (l.rec.remote && !l.rec.remote.endedAt) await this.endRemote(l, session as unknown as RemoteSession | undefined);
    else await session?.disconnect().catch(() => {});
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /** Deletes a cloud session's sandbox and task. One that fails stays undeleted, so closing it again retries. */
  private async endRemote(l: Live, session?: RemoteSession): Promise<void> {
    const remote = l.rec.remote;
    if (!remote || remote.endedAt) return;
    try {
      await (session ? session.end() : endCloud(await this.runtime(), remote));
      this.store.updateSession(l.rec.id, { remote: { ...l.rec.remote!, endedAt: new Date().toISOString() } });
      this.broadcast({ type: "session", session: this.summary(l) });
    } catch (e: any) {
      console.error(`switchyard: couldn't delete ${this.title(l)}'s cloud sandbox: ${e.message}`);
    }
  }

  /** `byHand` when the user reopened it themselves, rather than by sending it a message. */
  reopen(id: string, byHand = false) {
    const l = this.need(id);
    if (!l.rec.closedAt) return;
    this.store.updateSession(id, byHand ? { closedAt: undefined, reopenedByHand: true } : { closedAt: undefined });
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /** Parks every idle session in an effort; busy ones are left running. */
  async parkEffort(effortId: string) {
    for (const l of this.live.values()) if (l.rec.effortId === effortId) await this.park(l.rec.id).catch(() => {});
  }

  async resume(id: string) {
    const l = this.need(id);
    const wasLive = !!l.session;
    await this.ensureLive(l);
    if (!wasLive) await this.rearmSchedules(l).catch((e) => console.error(`switchyard: couldn't set ${this.title(l)}'s schedules up again: ${e.message}`));
  }

  /**
   * `by` is "agent" when a session that created this one answered, which isn't the user stepping in,
   * and "auto" when Switchyard answered with a question's own default once its deadline passed.
   */
  answer(id: string, requestId: string, response: any, by: "user" | "agent" | "auto" = "user") {
    const l = this.need(id);
    const p = l.pending.get(requestId);
    if (!p) throw new Error("that question was already answered");
    l.pending.delete(requestId);
    this.endFallback(l, p, true);
    this.record(l, by === "user" ? "answer" : "agent-answer", typeof response.answer === "string" ? response.answer : p.question);
    if (by === "user") this.store.updateSession(id, { userAt: new Date().toISOString() });
    const decided = by === "user" ? decisionFromAnswer(p, response) : undefined;
    if (decided) this.decide(l, { ...decided, by: "user" });
    if (p.kind === "ask" && typeof response.answer === "string") this.choices.settle(id, p.choices, response.answer);
    // Time a question waited before an agent answered it wasn't time waiting on the user.
    if (by === "agent" && !l.pending.size) l.waitingSince = undefined;
    p.resolve(p.kind === "ask"
      ? { answer: String(response.answer ?? ""), wasFreeform: !!response.wasFreeform, ...answerImages(p.images, response.attachments) }
      : p.kind === "form"
        ? { action: response.action ?? "accept", content: response.content ?? {} }
        : p.kind === "permission"
          ? { choice: ["once", "session"].includes(response.choice) ? response.choice : "deny", feedback: typeof response.feedback === "string" ? response.feedback : undefined, byUser: true }
          : { approved: !!response.approved, selectedAction: response.selectedAction, feedback: response.feedback });
    this.broadcast({ type: "pending", sessionId: id, pending: [...l.pending.values()].map(view) });
    this.setStatus(l, l.pending.size ? "waiting" : "running");
    this.broadcast({ type: "session", session: this.summary(l) });
    this.relayGone(l, p, typeof response.answer === "string" ? { by, answer: response.answer } : undefined);
  }

  private answerWithPick(id: string, text: string, label: string): boolean {
    const l = this.live.get(id);
    const ask = [...(l?.pending.values() ?? [])].filter((p) => p.kind === "ask").pop();
    const answer = ask && pickAnswer(ask, label, text);
    if (!answer) return false;
    this.answer(id, ask.requestId, answer);
    return true;
  }

  async mcp(id: string) {
    const l = this.need(id);
    if (!l.session) return { servers: Object.entries(l.t.mcp).map(([name, status]) => ({ name, status })) };
    const res = await l.session.rpc.mcp.list();
    return { servers: (res.servers ?? []).map((s: any) => ({ name: s.name, status: s.status, error: s.error })) };
  }

  async mcpLogin(id: string, serverName: string) {
    const l = this.need(id);
    this.localOnly(l, "Signing in to an MCP server");
    const res = await (await this.ensureLive(l)).rpc.mcp.oauth.login({ serverName, clientName: "Switchyard", callbackSuccessMessage: "Signed in. You can close this tab and go back to Switchyard." });
    return { url: res.authorizationUrl };
  }

  /**
   * The effort's decisions a session sees: in an area, only its own thread's and the area-wide ones.
   * `creator` covers a session that isn't in the store yet.
   */
  private decisionsShown(effort: Effort, sessionId: string | undefined, creator?: string): Decision[] {
    const all = this.store.decisions.of(effort.id);
    if (!isArea(effort)) return all;
    const creatorOf = (id: string) => creatorId(this.store.session(id));
    const thread = sessionThread(sessionId, creatorOf, this.store.sessions().map((s) => s.id));
    if (creator) for (const id of sessionThread(creator, creatorOf, [])) thread.add(id);
    return decisionsFor(effort, all, thread);
  }

  /** The area-wide decisions that reach a conversation through its topic, from areas other than `effortId`, as a note. `ids` are the session and, while it isn't in the store yet, its creator. */
  private topicDecisions(ids: (string | undefined)[], effortId?: string): string | undefined {
    const topic = ids.map((id) => topicOf(id ?? "", (x) => this.store.session(x))).find(Boolean);
    return topicDecisionsNote(topic, topicWide(topic, this.store.efforts(), (id) => this.store.decisions.of(id), effortId));
  }

  /** Records a decision in the session's effort, if that effort keeps them. */
  private decide(l: Live, d: Omit<Decision, "id" | "at" | "effortId" | "sessionId">): Decision | undefined {
    const effort = goalEffortOf(l.rec, this.store.efforts());
    if (!effort || !tracksGoals(effort)) return undefined;
    const decision = this.store.decisions.add({ ...d, effortId: effort.id, sessionId: l.rec.id });
    this.broadcast({ type: "decisions", effortId: effort.id });
    return decision;
  }

  /** What changed in the session's effort since it last heard, or that it moved, and the time that note covers up to. */
  private effortChanges(l: Live): { note: string; at: string } | undefined {
    const effort = this.store.effort(l.rec.effortId);
    if (!effort) return undefined;
    const at = new Date().toISOString();
    const decisions = this.decisionsShown(effort, l.rec.id);
    const note = l.rec.movedFrom
      ? movedNote(l.rec.movedFrom, effort, decisions)
      : changesNote(effort, decisions, l.rec.effortSeenAt ?? l.rec.createdAt, l.rec.id);
    return note ? { note, at } : undefined;
  }

  /** The filing note for a new session in `effort`: where it could go, and the open sessions it might repeat. */
  private filingNoteFor(effort: Effort, sessionId?: string): string {
    const effortName = (id: string) => this.store.effort(id)?.name ?? id;
    const listed = (r: SessionRecord) => ({ id: r.id, title: r.display ?? r.title ?? "(untitled)", effort: effortName(r.effortId), lastActiveAt: r.lastActiveAt, ...(r.topic ? { topic: r.topic } : {}) });
    const leads = Object.fromEntries(this.store.efforts().flatMap((e) => { const lead = this.leadOf(e); return lead ? [[e.id, lead]] : []; }));
    // Work in an effort with a lead goes to the lead, so its other sessions aren't offered.
    const open = this.store.sessions()
      .filter((r) => r.id !== sessionId && !r.closedAt && !r.parentId && !r.startedBy && !r.adoptedBy && !r.automation && !r.remote && r.effortId !== DEFAULT_EFFORT && (!leads[r.effortId] || leads[r.effortId] === r.id))
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
      .slice(0, NOTE_SESSIONS)
      .map(listed);
    // A conversation that handed its first message on was never a conversation of its own.
    const handedOn = new Set(this.store.sessions().flatMap((r) => r.routed?.map((x) => x.from) ?? []));
    const since = new Date(Date.now() - FINISHED_MS).toISOString();
    const finished = this.store.sessions()
      .filter((r) => r.id !== sessionId && r.closedAt && r.closedAt > since && !creatorId(r) && !r.automation && !r.remote && r.effortId !== DEFAULT_EFFORT && !handedOn.has(r.id))
      .sort((a, b) => b.closedAt!.localeCompare(a.closedAt!))
      .slice(0, NOTE_FINISHED)
      .map(listed);
    return filingNote(effort, this.store.efforts(), open, leads, finished);
  }

  // ---- leads (see leads.ts) ----

  /** The effort a session leads, while it's open and the effort can have one. */
  private leadEffort(id: string): Effort | undefined {
    return this.store.efforts().find((e) => e.leadId === id && this.leadOf(e) === id);
  }

  /** The effort's lead, if it has one that's open. Scratch, Automation runs and archived efforts have none. */
  leadOf(effort: Effort | undefined): string | undefined {
    if (!effort?.leadId || effort.archivedAt || !tracksGoals(effort)) return undefined;
    const r = this.store.session(effort.leadId);
    return r && !r.closedAt ? r.id : undefined;
  }

  private leadAboveId(id: string): string | undefined {
    return leadAbove(id, (x) => this.store.session(x), (x) => !!this.leadEffort(x));
  }

  /** The system note's part about a lead's or a worker's role. */
  private roleNote(inEffort?: { effort: Effort; sessionId?: string; creator?: string }): string | undefined {
    const id = inEffort?.sessionId;
    if (!inEffort || !id) return undefined;
    if (inEffort.effort.leadId === id && !inEffort.effort.archivedAt && tracksGoals(inEffort.effort)) return leadNote(inEffort.effort.name);
    const creator = inEffort.creator;
    const lead = this.leadAboveId(id) ?? (creator && (this.leadEffort(creator) ? creator : this.leadAboveId(creator)));
    return lead ? workerNote(lead) : undefined;
  }

  /** Makes a session the effort's lead, taking on its open top-level sessions. Returns what to tell the session. */
  private becomeLead(effort: Effort, id: string): string {
    this.broadcast({ type: "effort", effort: this.store.updateEffort(effort.id, { leadId: id }) });
    const adopted = this.adoptInto(effort.id, id);
    const l = this.live.get(id);
    if (l) this.broadcast({ type: "session", session: this.summary(l) });
    return `${leadNote(effort.name)}${adopted.length ? `\n\n${adoptedNote(adopted)}` : ""}`;
  }

  /** Marks the effort's open top-level sessions as working for its lead. */
  private adoptInto(effortId: string, leadId: string, exclude: string[] = []): { id: string; title: string }[] {
    const taken = adoptable(this.store.sessions(), effortId, leadId, (x) => !!this.leadEffort(x), exclude);
    return taken.map((r) => {
      this.store.updateSession(r.id, { adoptedBy: leadId });
      const l = this.live.get(r.id);
      if (l) this.broadcast({ type: "session", session: this.summary(l) });
      return { id: r.id, title: l ? this.title(l) : r.display ?? r.title ?? r.id };
    });
  }

  /**
   * Has the effort's live lead take on a top-level session it should already have: one left out when
   * the lead took over (such as the session that asked for it), or one whose creator has since closed.
   * Returns what to tell the lead, as any adoption does.
   */
  private adoptStray(l: Live): string | undefined {
    const effort = this.store.effort(l.rec.effortId);
    const lead = this.leadOf(effort);
    if (!effort || !lead || l.rec.closedAt || l.rec.adoptedBy === lead) return undefined;
    if (!adoptable(this.store.sessions(), effort.id, lead, (x) => !!this.leadEffort(x)).some((r) => r.id === l.rec.id)) return undefined;
    this.store.updateSession(l.rec.id, { adoptedBy: lead });
    this.broadcast({ type: "session", session: this.summary(l) });
    console.log(`switchyard: ${effort.name}'s lead took on ${this.title(l)}`);
    return adoptedNote([{ id: l.rec.id, title: this.title(l) }]);
  }

  /** Once the broker has its sessions back, leads take on any top-level session they missed. */
  private adoptStrays(): void {
    for (const l of this.live.values()) {
      const note = this.adoptStray(l);
      if (note) this.tellCreator(l, note);
    }
  }

  /**
   * Sends a message to an effort: to its lead, starting one if it has none. This is how the user's
   * New session and an effort's message box reach a lead, and what a front desk above the leads would call.
   * `exclude` keeps sessions out of the lead's adoption, and `lead` names an open session in the effort
   * to make its lead when it has none. A live lead also takes on top-level sessions that arrived since
   * it started. Returns the lead's id.
   */
  async messageEffort(effortId: string, text: string, opts: { images?: Image[]; agentMode?: AgentMode; exclude?: string[]; lead?: string } = {}): Promise<string> {
    const effort = this.store.effort(effortId);
    if (!effort || effort.archivedAt || !tracksGoals(effort)) throw new Error(`${effort?.name ?? effortId} can't have a lead`);
    const live = this.leadOf(effort);
    let intro = "";
    let id = live;
    if (opts.lead && opts.lead !== live) {
      const rec = this.store.session(opts.lead);
      if (live) throw new Error(`${effort.name} already has a lead (${live})`);
      if (!rec || rec.closedAt || rec.effortId !== effort.id) throw new Error(`${opts.lead} isn't an open session in ${effort.name}`);
      this.store.updateSession(rec.id, { adoptedBy: undefined });
      id = rec.id;
      intro = this.becomeLead(effort, id);
    } else if (id) {
      const adopted = this.adoptInto(effort.id, id, opts.exclude);
      if (adopted.length) intro = adoptedNote(adopted);
    } else {
      let starting = this.leadStarting.get(effortId);
      if (!starting) {
        starting = this.startLead(effort, opts).finally(() => this.leadStarting.delete(effortId));
        this.leadStarting.set(effortId, starting);
        ({ id, intro } = await starting);
      } else id = (await starting).id;
    }
    const prompt = [intro, text.trim()].filter(Boolean).join("\n\n");
    if (prompt || opts.images?.length) await this.send(id, prompt, "next", opts.agentMode ?? this.modeOf(id) ?? "autopilot", opts.images);
    return id;
  }

  private async startLead(effort: Effort, opts: { agentMode?: AgentMode; exclude?: string[] }): Promise<{ id: string; intro: string }> {
    const id = randomUUID();
    // Named before the session starts, so its system note says it's the lead.
    this.store.updateEffort(effort.id, { leadId: id });
    try {
      await this.create(effort.id, { sessionId: id, lead: true, agentMode: opts.agentMode ?? "autopilot" });
    } catch (e) {
      this.store.updateEffort(effort.id, { leadId: undefined });
      throw e;
    }
    this.broadcast({ type: "effort", effort });
    const adopted = this.adoptInto(effort.id, id, opts.exclude);
    const l = this.live.get(id);
    if (l) this.broadcast({ type: "session", session: this.summary(l) });
    console.log(`switchyard: started a lead for ${effort.name}${adopted.length ? `, taking on ${adopted.length} session${adopted.length === 1 ? "" : "s"}` : ""}`);
    return { id, intro: adoptedNote(adopted) };
  }

  /** Holds a worker's question for its lead; it goes to the user if the lead hasn't answered in time. */
  private hold(l: Live, p: Pending, leadId: string): void {
    // The runtime asks again after a broker restart; the hold counts from the first time.
    const askedAt = this.askedTimes.get(this.fallbackKey(l, p));
    p.ts = p.heldAt = new Date(askedAt).toISOString();
    p.heldFor = leadId;
    p.holdTimer = setTimeout(() => this.release(l, p, `its lead didn't answer within ${Math.round(LEAD_HOLD_MS / 60_000)} minutes`), releaseDelay(askedAt, Date.now()));
  }

  /** A held question goes to the user, as any other question does. */
  private release(l: Live, p: Pending, why: string): void {
    if (l.pending.get(p.requestId) !== p || !p.heldFor) return;
    clearTimeout(p.holdTimer);
    p.heldFor = p.heldAt = p.holdTimer = undefined;
    console.log(`switchyard: passing ${this.title(l)}'s question to the user: ${why}`);
    this.armFallback(l, p);
    this.broadcast({ type: "pending", sessionId: l.rec.id, pending: [...l.pending.values()].map(view) });
    this.broadcast({ type: "session", session: this.summary(l) });
    this.alert(l, "waiting", p.question);
  }

  private releaseHeldFor(leadId: string, why: string): void {
    for (const l of this.live.values()) for (const p of [...l.pending.values()]) if (p.heldFor === leadId) this.release(l, p, why);
  }

  /** What file_session does: works out where the session goes, and moves it once its turn ends. */
  async fileSession(id: string, args: { to?: string; newGoal?: { name: string; goal: string; doneWhen: string; steps?: string[]; area?: string }; loose?: boolean; continueIn?: string; handoff?: string }): Promise<string> {
    const l = this.need(id);
    const given = [args.to, args.newGoal, args.loose, args.continueIn].filter((x) => x !== undefined && x !== false).length;
    if (given !== 1) throw new Error("Give exactly one of to, newGoal, loose or continueIn");
    const done = (fileTo: string | undefined, said: string) => {
      this.store.updateSession(id, { unfiled: undefined, fileTo });
      return said;
    };
    if (args.continueIn) {
      const target = this.store.session(args.continueIn);
      if (!target || target.id === id || target.remote) throw new Error("No open local session with that id");
      const handoff = String(args.handoff ?? "").trim();
      if (!handoff) throw new Error("Give the handoff: the user's request and anything you found");
      const reopened = !!target.closedAt;
      await this.send(target.id, `(Switchyard: the user asked about this in a new session, which handed it over to you${this.leadEffort(target.id) ? " as this effort's lead" : " since you were already on it"}.)\n\n${handoff}`, "next", this.modeOf(id) ?? "autopilot");
      this.handedTo.set(id, target.id);
      // Stamped after the send, so a later message from the user shows as newer (see separate).
      this.store.updateSession(target.id, { routed: [...(target.routed ?? []), { from: id, at: new Date().toISOString(), ...(reopened ? { reopened } : {}) }] });
      const to = this.leadEffort(target.id)?.name ?? target.display ?? target.title ?? target.id;
      return done("close", `Handed over to "${to}". Tell the user in one line, with the link on its name: ${mdLink(to, target.id)}. This session closes when your turn ends.`);
    }
    if (args.loose) return done(l.rec.effortId === SCRATCH_ID ? undefined : SCRATCH_ID, "Filed as a one-off in Scratch.");
    if (args.to) {
      const effort = this.store.effort(args.to);
      if (!effort || effort.archivedAt || !tracksGoals(effort)) throw new Error(`No open effort with id ${args.to}`);
      const lead = this.leadOf(effort);
      if (lead && lead !== id) {
        if (!String(args.handoff ?? "").trim()) throw new Error(`"${effort.name}" has a lead, session ${lead}. Hand the task to it instead: file_session with continueIn "${lead}" and a handoff holding the user's request and anything you found.`);
        return this.fileSession(id, { continueIn: lead, handoff: args.handoff });
      }
      const said = `Filed under "${effort.name}"${effort.id === l.rec.effortId ? "" : "; the move happens when your turn ends"}.`;
      return done(effort.id === l.rec.effortId ? undefined : effort.id, lead === id ? said : `${said} ${this.becomeLead(effort, id)}`);
    }
    const g = args.newGoal!;
    const name = String(g.name ?? "").trim();
    if (!name || !String(g.goal ?? "").trim() || !String(g.doneWhen ?? "").trim()) throw new Error("A new goal needs a name, the goal and its done-when");
    const area = g.area ? this.store.effort(g.area) : undefined;
    if (g.area && (!area || !isArea(area))) throw new Error(`No area with id ${g.area}`);
    const effort = this.store.updateEffort(this.store.createEffort(name).id, area ? { under: area.id } : {});
    const steps = (g.steps ?? []).map((text) => ({ text: String(text), done: false }));
    const { effort: withGoal } = this.store.setGoal(effort.id, { text: g.goal, doneWhen: g.doneWhen, steps }, { by: "agent", sessionId: id, why: "A new session filed itself here" });
    this.broadcast({ type: "effort", effort: withGoal });
    this.broadcast({ type: "decisions", effortId: effort.id });
    return done(effort.id, `Started the goal "${effort.name}" (id ${effort.id})${area ? ` under ${area.name}` : ""}; this session moves there when your turn ends. Work toward it. ${this.becomeLead(withGoal, id)}`);
  }

  /** Tags a top-level conversation with a topic, reusing an existing one that matches; an empty name clears it. */
  setTopic(id: string, name: string): string | undefined {
    const l = this.need(id);
    if (this.tops().get(id) !== id) throw new Error("A helper shows its top conversation's topic; set it there");
    const topic = matchTopic(name, topics(this.store.sessions().filter((r) => r.id !== id)));
    this.store.updateSession(id, { topic });
    const parentOf = (x: string) => creatorId(this.store.session(x));
    for (const x of this.live.values()) if (x === l || descendsFrom(x.rec.id, id, parentOf)) this.broadcast({ type: "session", session: this.summary(x) });
    return topic;
  }

  topics(): string[] {
    return topics(this.store.sessions());
  }

  /**
   * Undoes a new conversation handing its first message to another (Keep separate, or Start fresh
   * for one it reopened): the new one takes the task back, and the other drops it, closing again if
   * it was reopened for it and the user hasn't written to it since.
   */
  async separate(id: string): Promise<void> {
    this.need(id);
    const target = this.store.sessions().find((r) => r.routed?.some((x) => x.from === id));
    const routed = target?.routed?.find((x) => x.from === id);
    if (!target || !routed) throw new Error("That conversation wasn't added to another one");
    // Its turn may not have ended yet, and the close it asked for would then still happen.
    this.store.updateSession(id, { fileTo: undefined });
    this.handedTo.delete(id);
    const to = this.live.get(target.id);
    const name = to ? this.title(to) : target.title ?? target.id;
    if (routed.reopened && !(target.userAt && target.userAt > routed.at)) await this.close(target.id);
    else await this.send(target.id, "(Switchyard: the user moved the message that a new conversation handed you back to that conversation. Drop any work you started on it, and carry on with what you were doing before.)", "next", this.modeOf(target.id) ?? "autopilot");
    await this.send(id, `(Switchyard: the user wants this kept as its own conversation rather than added to "${name}". Carry on with the task here, and don't hand it over again.)\n\n${topicNote(this.topics())}`, "after", this.modeOf(id) ?? "autopilot");
    // Dropped only once both have heard, so a failed send can be tried again.
    const rest = (this.store.session(target.id)?.routed ?? []).filter((x) => x.from !== id);
    this.store.updateSession(target.id, { routed: rest.length ? rest : undefined });
    if (to) this.broadcast({ type: "session", session: this.summary(to) });
  }

  private topicTool() {
    return defineTool("set_topic", {
      description: "Tag this conversation with its topic, a short name for the part of the user's life or work it belongs to (NAS, Money, Switchyard). Reuses an existing topic whose name matches. Switchyard's list shows it on the conversation's row.",
      parameters: { type: "object", properties: { topic: { type: "string", description: "An existing topic when one fits, else a new one of a word or two" } }, required: ["topic"] },
      skipPermission: true,
      handler: (args: { topic: string }, inv: { sessionId: string }) => {
        const wanted = String(args.topic ?? "").trim();
        if (!wanted) throw new Error("Name the topic");
        const topic = this.setTopic(inv.sessionId, wanted);
        const shared = this.topicDecisions([inv.sessionId], this.store.session(inv.sessionId)?.effortId);
        return [topic === wanted ? `Tagged "${topic}".` : `Tagged "${topic}", the existing topic that matches.`, shared].filter(Boolean).join("\n\n");
      },
    });
  }

  /**
   * Carries out where a session filed itself: a move at the end of a model turn or once it's idle, a
   * close once it's idle. Tried again at the next of those if it can't happen yet.
   */
  private fileNow(l: Live, betweenTurns = false): Promise<void> {
    // One at a time, so turn ends close together can't move it twice.
    l.filing = (l.filing ?? Promise.resolve()).then(() => this.fileOnce(l, betweenTurns));
    return l.filing;
  }

  private async fileOnce(l: Live, betweenTurns: boolean): Promise<void> {
    const to = l.rec.fileTo;
    if (!to) return;
    if (to !== "close" && !this.store.effort(to)) {
      this.store.updateSession(l.rec.id, { fileTo: undefined });
      return;
    }
    try {
      if (to === "close") {
        this.store.updateSession(l.rec.id, { fileTo: undefined });
        // A window showing this session follows the work to where it went, before the close sends it to the effort's home.
        const next = this.handedTo.get(l.rec.id);
        this.handedTo.delete(l.rec.id);
        const target = next && this.store.session(next);
        if (target) this.broadcast({ type: "handover", from: l.rec.id, to: target.id, effortId: target.effortId });
        await this.close(l.rec.id);
        return;
      }
      await this.move(l.rec.id, to, { betweenTurns });
      // A new target filed while this one moved is left for the next turn end.
      if (this.store.session(l.rec.id)?.fileTo === to) this.store.updateSession(l.rec.id, { fileTo: undefined });
      this.broadcast({ type: "session", session: this.summary(l) });
    } catch (e: any) {
      // Between turns a sub-agent can still hold it, so only a failure at idle is worth logging.
      if (!betweenTurns) console.error(`switchyard: couldn't file ${this.title(l)} yet: ${e.message}`);
    }
  }

  /** Tools that let a session set its effort's goal and record what the user decided. */
  private effortTools() {
    const effortOf = (sessionId: string) => {
      const rec = this.store.session(sessionId);
      const effort = rec && goalEffortOf(rec, this.store.efforts());
      if (!effort || !tracksGoals(effort)) throw new Error(`${effort?.name ?? "This session's effort"} doesn't keep a goal or decisions. Move the session into an effort of its own first.`);
      return effort;
    };
    return [
      defineTool("set_goal", {
        description: "Set or change the goal of the Switchyard effort this session works in: the outcome it's for and how to tell it's done. Every session in the effort sees it, and each change is recorded as a decision. Set it when the effort has none and the user's request makes the outcome clear; change its text only when the user changes direction; mark it met only once its done-when is verified.",
        parameters: {
          type: "object",
          properties: {
            goal: { type: "string", description: "The outcome, in a sentence or two. Leave out to keep the current one." },
            doneWhen: { type: "string", description: "What has to be true to call it done, concrete enough to check" },
            status: { type: "string", enum: ["active", "met", "dropped"], description: "Leave out to keep the current status" },
            steps: { type: "array", items: { type: "object", properties: { text: { type: "string" }, done: { type: "boolean" } }, required: ["text"] }, description: "The whole list of sub-goals, in order, with the ones done checked. Replaces the current list; leave out to keep it." },
            why: { type: "string", description: "Why it changed: what the user said or what you verified" },
          },
        },
        skipPermission: true,
        handler: (args: { goal?: string; doneWhen?: string; status?: "active" | "met" | "dropped"; steps?: { text: string; done?: boolean }[]; why?: string }, inv: { sessionId: string }) => {
          const effort = effortOf(inv.sessionId);
          if (isArea(effort)) throw new Error(`${effort.name} is an area, which has no goal. Use file_session's newGoal to give this work one.`);
          const steps = Array.isArray(args.steps) ? args.steps.map((x) => ({ text: String(x?.text ?? ""), done: !!x?.done })) : undefined;
          const { effort: updated, decision, changed } = this.store.setGoal(effort.id, { text: args.goal, doneWhen: args.doneWhen, status: args.status, steps }, { by: "agent", sessionId: inv.sessionId, why: args.why });
          if (!changed) return "The goal already says that; nothing changed.";
          this.broadcast({ type: "effort", effort: updated });
          if (decision) this.broadcast({ type: "decisions", effortId: effort.id });
          const left = updated.goal?.steps?.filter((x) => !x.done).length;
          return `${decision?.text ?? "Updated the steps"}. Status: ${updated.goal?.status}.${left === 0 && updated.goal?.status === "active" ? " Every step is done: verify the done-when and mark the goal met." : ""}`;
        },
      }),
      defineTool("record_decision", {
        description: "Record something the user settled in conversation that other sessions in this Switchyard effort should follow: a direction, a constraint, or a choice between options. Answers to ask_user and plan approvals are recorded already, unless the answer asked something back. Not for your own implementation choices. In an area (a long-lived effort with many topics), a decision reaches only this session's thread unless areaWide is set.",
        parameters: {
          type: "object",
          properties: {
            decision: { type: "string", description: "What was decided, as an instruction another session could follow" },
            why: { type: "string", description: "The reason the user gave, if any" },
            areaWide: { type: "boolean", description: "In an area, whether it applies to every topic there, not only this session's thread. Leave out unless the user said so or it clearly does." },
          },
          required: ["decision"],
        },
        skipPermission: true,
        handler: (args: { decision: string; why?: string; areaWide?: boolean }, inv: { sessionId: string }) => {
          const effort = effortOf(inv.sessionId);
          if (!String(args.decision ?? "").trim()) throw new Error("Say what was decided");
          const wide = isArea(effort) && args.areaWide === true;
          const d = this.decide(this.need(inv.sessionId), { kind: "recorded", text: String(args.decision).trim(), ...(args.why?.trim() ? { why: args.why.trim() } : {}), by: "agent", ...(wide ? { areaWide: true } : {}) });
          if (!d) return "Not recorded.";
          return !isArea(effort) ? "Recorded. Other sessions in the effort will see it." : wide ? "Recorded. Every session in the area will see it." : "Recorded. Sessions in this thread will see it.";
        },
      }),
      defineTool("file_session", {
        description: "File this session under the Switchyard effort it belongs to, so the user never has to: an active goal it serves (`to`), a new goal for bounded work (`newGoal`), an area for an ongoing topic (`to`), or nowhere for a quick question (`loose`). Or, when another open session is already doing this same task, hand it over (`continueIn` with a `handoff`) and this session closes. Give exactly one of to, newGoal, loose or continueIn. The move happens when your turn ends.",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string", description: "The id of an existing effort: a goal this work serves, or an area" },
            newGoal: {
              type: "object",
              description: "A new effort for bounded work with a clear done-when",
              properties: {
                name: { type: "string", description: "A short name" },
                goal: { type: "string", description: "The outcome, in a sentence or two" },
                doneWhen: { type: "string", description: "What has to be true to call it done, concrete enough to check" },
                steps: { type: "array", items: { type: "string" }, description: "The parts of the work in order, if it splits into any" },
                area: { type: "string", description: "The id of the area it belongs under, if any" },
              },
              required: ["name", "goal", "doneWhen"],
            },
            loose: { type: "boolean", description: "A quick question or one-off that belongs nowhere: it stays in Scratch" },
            continueIn: { type: "string", description: "The id of an open session already doing this same task" },
            handoff: { type: "string", description: "With continueIn: the user's request and anything you found, as that session's next message" },
          },
        },
        skipPermission: true,
        handler: async (args: { to?: string; newGoal?: { name: string; goal: string; doneWhen: string; steps?: string[]; area?: string }; loose?: boolean; continueIn?: string; handoff?: string }, inv: { sessionId: string }) => this.fileSession(inv.sessionId, args),
      }),
      defineTool("start_outcome_effort", {
        description: "From a session in an area (a long-lived effort with many topics), move bounded work with a clear done-when into a new Switchyard effort of its own: it gets the goal, and a new session there starts from your handoff. Only after the user agreed to the move.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "A short name for the new effort" },
            goal: { type: "string", description: "The outcome, in a sentence or two" },
            doneWhen: { type: "string", description: "What has to be true to call it done, concrete enough to check" },
            handoff: { type: "string", description: "The new session's first message: the task, what was decided, what's still running, and which files and PRs matter" },
          },
          required: ["name", "goal", "doneWhen", "handoff"],
        },
        skipPermission: true,
        handler: async (args: { name: string; goal: string; doneWhen: string; handoff: string }, inv: { sessionId: string }) => {
          const area = effortOf(inv.sessionId);
          if (!isArea(area)) throw new Error(`${area.name} isn't an area; it has its own goal already.`);
          const name = String(args.name ?? "").trim(), handoff = String(args.handoff ?? "").trim();
          if (!name || !String(args.goal ?? "").trim() || !handoff) throw new Error("Give a name, the goal and a handoff");
          const effort = this.store.updateEffort(this.store.createEffort(name).id, { under: area.id });
          this.broadcast({ type: "effort", effort });
          const { effort: withGoal } = this.store.setGoal(effort.id, { text: args.goal, doneWhen: args.doneWhen ?? "" }, { by: "agent", sessionId: inv.sessionId, why: `Moved out of the area "${area.name}"` });
          this.broadcast({ type: "effort", effort: withGoal });
          // The new session leads the new effort; it's named lead before it starts, so its note says so.
          const leadId = randomUUID();
          this.store.updateEffort(effort.id, { leadId });
          const started = await this.create(effort.id, { sessionId: leadId, lead: true, prompt: handoff, name, startedBy: inv.sessionId, agentMode: this.modeOf(inv.sessionId) })
            .catch((e) => { this.store.updateEffort(effort.id, { leadId: undefined }); throw e; });
          this.broadcast({ type: "effort", effort: this.store.effort(effort.id)! });
          return `Started the effort "${effort.name}" (id ${effort.id}) with that goal, and a session there from your handoff. Tell the user with the link on its name, like ${mdLink(effort.name, started.id)}, and leave that work to it.`;
        },
      }),
    ];
  }

  /**
   * Tools that let a session see the questions its child sessions wait on, and answer the ones it
   * can. The user still sees each question, and can answer it first.
   */
  private childTools() {
    const parentOf = (id: string) => creatorId(this.store.session(id));
    const mine = (caller: string) => [...this.live.values()].filter((c) => c.pending.size && descendsFrom(c.rec.id, caller, parentOf));
    return [
      defineTool("child_questions", {
        description: "List the questions that sessions you started (with create_session or the API with from), and sessions they started, are waiting on: ask_user questions you can answer with answer_child_question, and forms, plan approvals and permission requests that only the user can answer.",
        parameters: { type: "object", properties: {} },
        skipPermission: true,
        handler: (_args: unknown, inv: { sessionId: string }) => {
          const caller = this.live.get(inv.sessionId);
          // A question listed here and then asked of the user in this turn passes these on, as one told about in a report does.
          for (const c of mine(inv.sessionId)) for (const p of c.pending.values()) if (caller && p.kind === "ask") (caller.relaying ??= new Set()).add(relayKey({ sessionId: c.rec.id, requestId: p.requestId }));
          const waiting = mine(inv.sessionId).flatMap((c) => [...c.pending.values()].map((p) => ({
            sessionId: c.rec.id, session: this.title(c), requestId: p.requestId, question: p.question,
            ...(p.kind === "ask" ? { choices: p.choices ?? [], freeformAllowed: p.allowFreeform !== false } : { onlyTheUserCanAnswer: p.kind }),
            ...(this.openCanvases(c).length ? { canvases: this.openCanvases(c).map(({ title, url }) => ({ title, url })), canvasesNote: "If you ask the user about this in this turn, Switchyard shows these, live, beside your question, so don't copy or screenshot them." } : {}),
            ...(p.said?.length ? { userToldItDirectly: p.said } : {}),
          })));
          return JSON.stringify(waiting.length ? waiting : "None of your child sessions is waiting on a question.");
        },
      }),
      defineTool("answer_child_question", {
        description: "Answer an ask_user question that a session you started (or one it started) is waiting on, as listed by child_questions. Answer only what you know from your task or the user's instructions; anything that needs the user's judgement, leave for them. The answer is one of the question's choices or, if it allows, your own words.",
        parameters: {
          type: "object",
          properties: {
            sessionId: { type: "string", description: "The child session's id" },
            requestId: { type: "string", description: "The question's requestId; needed only when the session has more than one waiting" },
            answer: { type: "string", description: "One of the choices, or your own words if the question allows them" },
          },
          required: ["sessionId", "answer"],
        },
        skipPermission: true,
        handler: (args: { sessionId: string; requestId?: string; answer: string }, inv: { sessionId: string }) => {
          const child = this.live.get(args.sessionId);
          if (!child || !descendsFrom(args.sessionId, inv.sessionId, parentOf)) throw new Error("You can only answer questions from sessions you created, or ones they created.");
          const ask = whichAsk([...child.pending.values()].filter((p) => p.kind === "ask"), args.requestId);
          if (typeof ask === "string") throw new Error(ask);
          const response = agentAnswer(ask, String(args.answer ?? ""));
          if (typeof response === "string") throw new Error(response);
          this.answer(child.rec.id, ask.requestId, response, "agent");
          console.log(`switchyard: ${this.title(this.need(inv.sessionId))} answered ${this.title(child)}'s question`);
          return `Answered: ${response.answer}`;
        },
      }),
    ];
  }

  /** Runs a Computer Use task in a `copilot -p` run, which the helper trusts without a dialog. */
  private computerUseTool(cwd: string) {
    return defineTool("computer_use", {
      description: "Use the Mac's desktop apps (see the screen, click, type, read app windows) through Copilot Computer Use. Hands the task to a separate Copilot run that has only the Computer Use tools and returns its report. It can't see this conversation, so describe the whole task: which app, what to do, and what to report back. It remembers earlier computer_use calls from this session but must re-find windows each time. Each call takes a few seconds or more, so give it whole tasks rather than single clicks.",
      parameters: {
        type: "object",
        properties: { task: { type: "string", description: "The complete task, including what to report back" } },
        required: ["task"],
      },
      handler: (args: { task: string }, inv: { sessionId: string; reportProgress?: (message: string) => Promise<void> }) => {
        const task = String(args.task ?? "").trim();
        if (!task) throw new Error("Describe the task");
        const l = this.live.get(inv.sessionId);
        return runComputerUse(COPILOT_BIN, task, {
          cwd,
          sessionId: inv.sessionId,
          model: l?.t.model ?? l?.rec.model,
          progress: (line) => { inv.reportProgress?.(line).catch(() => {}); },
        });
      },
    });
  }

  // ---- internals ----

  /** `staleName` is the first-message name a resumed session still carries, so the agent knows to replace it. */
  private config(cwd: string, onEvent: (e: any) => void, staleName?: string, inEffort?: { effort: Effort; automation: boolean; sessionId?: string; creator?: string; unfiled?: boolean }) {
    const settings = cliSettings();
    const named = staleName
      ? `${SWITCHYARD_NOTE} This session's name is still the user's first message ("${staleName}"), so call rename_session at the start of your next turn.`
      : SWITCHYARD_NOTE;
    const aboutEffort = inEffort && effortNote(inEffort.effort, this.decisionsShown(inEffort.effort, inEffort.sessionId, inEffort.creator), { automation: inEffort.automation });
    const filing = inEffort?.unfiled && `${this.filingNoteFor(inEffort.effort, inEffort.sessionId)}\n\n${topicNote(topics(this.store.sessions()))}`;
    const aboutTopic = inEffort && this.topicDecisions([inEffort.sessionId, inEffort.creator], inEffort.effort.id);
    const note = [named, aboutEffort, aboutTopic, this.roleNote(inEffort), filing].filter(Boolean).join("\n\n");
    return {
      workingDirectory: cwd,
      clientName: "switchyard",
      enableConfigDiscovery: true,
      ...(process.env.SWITCHYARD_MODEL ? { model: process.env.SWITCHYARD_MODEL } : {}),
      filesystem: { additionalDirectories: [SRC] },
      // The CLI finds skills through its settings; an SDK session only sees the ones it's given.
      skills: { directories: settings.skillDirectories, disabledSkills: settings.disabledSkills },
      // Nor does it run the user's hooks unless told where they are.
      hooks: {
        directories: [join(COPILOT_HOME, "hooks")],
        handlers: {
          // The agent otherwise reads only "The host could not create the session", so it can't tell what to fix.
          onPostToolUseFailure: (input: { toolName: string }, inv: { sessionId: string }) => {
            const why = input.toolName === "create_session" ? this.createFailures.get(inv.sessionId) : undefined;
            if (!why) return;
            this.createFailures.delete(inv.sessionId);
            return { additionalContext: `Switchyard couldn't create that session: ${why}` };
          },
        },
      },
      // An SDK session leaves image_generation off unless asked; the CLI turns it on by default.
      // Computer Use goes through computer_use instead of the session's own tools, which would make the
      // user approve the runtime in a macOS dialog again and again (see computer-use.ts).
      // Programmatic tool calling (run_program) is off by default in preview; on, it chains tool calls in one
      // model turn and cut cost up to 46% on Opus 5.5 in GitHub's evals. Not persisted, so every resume re-sends it.
      tools: { imageGeneration: { enabled: true }, programmaticToolCalling: { enabled: true }, definitions: [...this.childTools(), ...this.effortTools(), this.topicTool(), this.freshTool(), this.computerUseTool(cwd)], excludedTools: DIRECT_TOOLS },
      permissions: { onRequest: (req: any, inv: any) => this.permit(req, inv) },
      events: { streaming: true, onEvent },
      // Switchyard can show canvases, so the agent gets the canvas tools, Switchyard's own canvases,
      // and extension canvases (from ~/.copilot/extensions).
      // Without this the agent answers questions about its own UI as if it ran in the terminal CLI.
      systemMessage: { mode: "append" as const, content: note },
      canvases: { requestRenderer: true, definitions: [this.choices.canvas, this.pages.canvas], provider: { id: "switchyard", name: "Switchyard" } },
      extensions: { enabled: true },
      interaction: {
        onUserInputRequest: (req: any, inv: { sessionId: string }) =>
          this.wait(inv.sessionId, { kind: "ask", requestId: req.requestId, question: req.question, choices: req.choices, allowFreeform: req.allowFreeform ?? true, images: req.imageAttachmentConstraints })
            .then((a) => { if (a === UNANSWERED) throw new Error(UNANSWERED_TEXT); return a; }),
        onElicitationRequest: (ctx: any) =>
          this.wait(ctx.sessionId, { kind: "form", question: ctx.message, schema: ctx.requestedSchema, mode: ctx.mode, url: ctx.url }),
        onExitPlanModeRequest: (req: any, inv: { sessionId: string }) =>
          this.wait(inv.sessionId, { kind: "plan", requestId: req.requestId, question: req.summary, planContent: req.planContent, actions: req.actions, recommended: req.recommendedAction }),
      },
    };
  }

  /** Autopilot approves tool use; otherwise the request waits for the user as a card in the thread. */
  private async permit(request: any, inv: { sessionId: string; managedSettingsEnabled?: boolean; promptRequest?: any }) {
    const l = this.live.get(inv.sessionId);
    if (l && !asksFirst(l.mode, request, inv)) return { kind: "approve-once" as const };
    const permission = describePermission(request, inv.promptRequest);
    // Nothing may be awaited before this: the runtime's permission.requested event, which carries
    // the request's id, reaches onEvent straight after this handler is called.
    const answer: { choice: PermissionChoice; feedback?: string; byUser?: boolean } = await this.wait(inv.sessionId, { kind: "permission", question: permissionSummary(permission), permission, toolCallId: request.toolCallId });
    const result = permissionResult(answer.choice, request, inv.promptRequest, answer.feedback);
    return answer.byUser ? sdk.createAttributedPermissionResult(result, { source: "human_response", responseCapability: "interactive", surface: "sdk", outcome: "prompted_user" }) : result;
  }

  private wait(sessionId: string, p: Omit<Pending, "requestId" | "ts" | "resolve"> & { requestId?: string }): Promise<any> {
    const l = this.live.get(sessionId);
    if (!l) return Promise.resolve(cancelled(p));
    return new Promise((resolve) => {
      const pending: Pending = { ...p, requestId: p.requestId ?? randomUUID(), runtimeId: p.requestId, ts: new Date().toISOString(), resolve };
      if (p.kind === "ask") pending.said = this.saidSince(l);
      if (p.kind === "ask") this.linkRelays(l, pending);
      l.pending.set(pending.requestId, pending);
      const leadId = this.leadAboveId(sessionId);
      const lead = leadId ? this.live.get(leadId) : undefined;
      const held = holdsAsk(p.kind, lead && { closed: !!lead.rec.closedAt, status: lead.t.status });
      if (held) this.hold(l, pending, lead!.rec.id);
      else if (p.kind === "ask") this.armFallback(l, pending);
      this.broadcast({ type: "pending", sessionId, pending: [...l.pending.values()].map(view) });
      this.setStatus(l, "waiting");
      this.broadcast({ type: "session", session: this.summary(l) });
      if (held) {
        console.log(`switchyard: holding ${this.title(l)}'s question for its lead ${this.title(lead!)}`);
        const note = leadAskNote(this.title(l), l.rec.id, p.question, p.choices, this.openCanvases(l), pending.said);
        l.heardAt = new Date().toISOString();
        this.deliverReport(lead!, note, [relayKey({ sessionId: l.rec.id, requestId: pending.requestId })]);
        return;
      }
      this.alert(l, "waiting", p.question);
      if (p.kind === "ask") this.tellCreator(l, childAskNote(this.title(l), l.rec.id, p.question, p.choices, this.openCanvases(l), pending.said), [relayKey({ sessionId: l.rec.id, requestId: pending.requestId })]);
    });
  }

  /**
   * Passes news from a session to the session that started it (create_session, or the API with
   * `from`), so a session farming out work hears back without booking checks. Nothing goes to a
   * creator that has closed, as one that handed its work over with file_session has.
   */
  /** What the user said in a session since its creator last heard from it. */
  private saidSince = (l: Live): string[] => userSaid(l.t.items, l.heardAt, !l.rec.adoptedBy);

  private tellCreator(l: Live, message: string, relays: string[] = []): void {
    const creator = this.live.get(creatorId(l.rec) ?? "");
    if (!creator || creator === l || creator.rec.closedAt) return;
    l.heardAt = new Date().toISOString();
    this.deliverReport(creator, message, relays);
  }

  /**
   * The runtime continues an autopilot request within half a second of its idle. A pause that lasts
   * longer, with the runtime not working, means the request ended without an autopilot_stopped this
   * broker saw, as when it was reattached after a restart with only the history to say a request was
   * open. Without this the session would show as running until some later event.
   */
  private checkPause(l: Live): void {
    clearTimeout(l.pauseCheck);
    l.pauseCheck = setTimeout(async () => {
      l.pauseCheck = undefined;
      const session = l.session;
      if (!session || !l.t.autopilotPaused || l.t.status !== "running") return;
      const processing = await session.rpc.metadata.isProcessing().then((r) => r.processing, () => true);
      if (processing || l.session !== session || !l.t.autopilotPaused || l.t.status !== "running") return;
      this.onEvent(l, { type: "session.autopilot_stopped", data: { reason: "runtime_idle" }, ephemeral: true });
      const note = this.adoptStray(l);
      if (note) this.tellCreator(l, note);
    }, PAUSE_CHECK_MS);
  }

  /** A turn the runtime is in the middle of, including one stopped on a question. */
  private midTurn = (l: Live) => ["running", "starting", "waiting"].includes(l.t.status);

  /** A message enqueued while the creator's turn runs can be lost (seen 2026-12-15), so it waits for that turn to end. */
  private deliverReport(creator: Live, message: string, relays: string[] = []): void {
    const held = { message, ...(relays[0] ? { relay: relays[0] } : {}) };
    this.store.updateSession(creator.rec.id, { heldReports: [...(creator.rec.heldReports ?? []), held] });
    if (!this.midTurn(creator)) this.passHeld(creator);
  }

  /** Passes on the reports held for a session's turn, once that turn has ended. */
  /** They stay on disk until the session has taken them, so a failed send or a restart meanwhile loses none. */
  private passHeld(l: Live): void {
    const held = l.rec.heldReports;
    if (!held?.length || this.passing.has(l.rec.id)) return;
    // A question that ended while its report waited would only get asked again.
    const keep = held.filter((h) => !h.relay || this.stillAsks(h.relay));
    const drop = (gone: typeof held) => {
      const rest = (l.rec.heldReports ?? []).filter((h) => !gone.includes(h));
      this.store.updateSession(l.rec.id, { heldReports: rest.length ? rest : undefined });
    };
    if (keep.length < held.length) drop(held.filter((h) => !keep.includes(h)));
    if (!keep.length) return;
    this.passing.add(l.rec.id);
    setTimeout(async () => {
      try {
        await this.resume(l.rec.id);
        for (const r of keep.flatMap((k) => k.relay ?? [])) (l.relaying ??= new Set()).add(r);
        await l.session!.send({ prompt: keep.map((k) => k.message).join("\n\n---\n\n"), mode: "enqueue", agentMode: l.mode ?? "autopilot", source: "system" } as any);
        drop(keep);
      } catch (err) {
        console.error(`switchyard: couldn't pass a report to ${this.title(l)}; it's kept for its next idle:`, err);
      } finally {
        this.passing.delete(l.rec.id);
      }
    }, 0);
  }

  /** Tells a session's creator how its turn ended, flagging a reply that waits on something nothing will wake it for. */
  private reportTurnEnd(l: Live, adoptNote?: string): void {
    const turn = l.reportTurn;
    l.reportTurn = false;
    if (l.rec.reportSince) this.store.updateSession(l.rec.id, { reportSince: undefined });
    const reply = turn ? lastReply(l.t.items, l.turnSince) : undefined;
    const send = (unwoken: boolean) => {
      const done = turn ? childDoneNote(this.title(l), l.rec.id, reply, !!creatorId(l.rec) && this.leadAboveId(l.rec.id) === creatorId(l.rec), unwoken) : undefined;
      this.tellCreator(l, [adoptNote, done].filter(Boolean).join("\n\n"));
    };
    if (!saysWaiting(reply) || this.canWake(l)) return send(false);
    // A schedule booked in that turn may not be read yet.
    this.refreshSchedules(l).catch(() => undefined).then(() => send(!this.canWake(l)));
  }

  /** Whether something will start a turn in an idle session without anyone messaging it. */
  private canWake(l: Live): boolean {
    if (l.scheduleEntries.length || this.watches.of(l.rec.id).length || watching(l.rec.prWatch)) return true;
    if (l.pending.size || l.outbox.length || waitingOn(l.t, l.shells)) return true;
    // A session it started reports back when its turn ends.
    return [...this.live.values()].some((c) => c !== l && !c.rec.closedAt && creatorId(c.rec) === l.rec.id && this.midTurn(c));
  }

  /**
   * After a broker restart, a reattached session may have ended a turn while no broker heard, so
   * nothing reports it, and reports held for its turn wait on an idle that already passed.
   */
  private catchUpReports(l: Live): void {
    if (this.midTurn(l)) return;
    if (l.reportTurn) this.reportTurnEnd(l);
    this.passHeld(l);
  }

  private fallbackKey = (l: Live, p: Pending) => `${l.rec.id}:${p.runtimeId ?? p.question}`;

  /** A question that names a default and a deadline gets answered with that default when the deadline passes. */
  private armFallback(l: Live, p: Pending): void {
    const askedAt = this.askedTimes.get(this.fallbackKey(l, p));
    // The runtime asks again after a broker restart; the tray keeps the original time.
    p.ts = new Date(askedAt).toISOString();
    const f = questionFallback(p, askedAt);
    if (!f) return;
    p.fallback = f;
    p.fallbackTimer = setTimeout(() => {
      if (l.pending.get(p.requestId) !== p) return;
      console.log(`switchyard: answered ${this.title(l)}'s question with its default, "${f.answer}"`);
      this.answer(l.rec.id, p.requestId, { answer: autoAnswerText(f), wasFreeform: true }, "auto");
    }, Math.max(0, f.deadline - Date.now()));
  }

  /** Stops a question's default; an answered question's time is forgotten, a dropped one's kept for when the runtime asks again. */
  private endFallback(l: Live, p: Pending, answered = false): void {
    clearTimeout(p.fallbackTimer);
    clearTimeout(p.holdTimer);
    if (answered && p.kind === "ask") this.askedTimes.forget(this.fallbackKey(l, p));
  }

  /** Drops questions the session no longer waits on, answering any still open as cancelled. */
  private dropPending(l: Live, which: (p: Pending) => boolean, next: Status = "running"): void {
    const gone = [...l.pending.values()].filter(which);
    if (!gone.length) return;
    for (const p of gone) {
      l.pending.delete(p.requestId);
      this.endFallback(l, p);
      p.resolve(cancelled(p));
    }
    this.broadcast({ type: "pending", sessionId: l.rec.id, pending: [...l.pending.values()].map(view) });
    if (!l.pending.size && l.t.status === "waiting") this.setStatus(l, next);
    this.broadcast({ type: "session", session: this.summary(l) });
    for (const p of gone) this.relayGone(l, p, undefined);
  }

  /**
   * Ties a question to the questions it passes on: those from sessions this one started that its
   * current turn was told about and that still wait. A held one stops counting down to the user
   * while this copy is open, so it isn't asked twice.
   */
  private stillAsks(key: string): boolean {
    const [sessionId, requestId] = key.split(" ");
    return this.live.get(sessionId)?.pending.get(requestId)?.kind === "ask";
  }

  private linkRelays(l: Live, p: Pending): void {
    const relays = [...(l.relaying ?? [])].filter((k) => this.stillAsks(k)).map((k) => { const [sessionId, requestId] = k.split(" "); return { sessionId, requestId }; })
      .filter((r) => r.sessionId !== l.rec.id);
    if (!relays.length) return;
    p.relays = relays;
    for (const r of relays) clearTimeout(this.live.get(r.sessionId)!.pending.get(r.requestId)!.holdTimer);
    console.log(`switchyard: ${this.title(l)}'s question passes on ${relays.map((r) => this.title(this.live.get(r.sessionId)!)).join(", ")}'s`);
  }

  /** Sessions with an open question passing on one of `id`'s. */
  private relayers(id: string): Live[] {
    return [...this.live.values()].filter((x) => [...x.pending.values()].some((q) => q.relays?.some((r) => r.sessionId === id)));
  }

  /**
   * After a question ends: a copy passing it on closes once nothing it passes on still waits, and
   * if the question was itself such a copy, a held question it passed on counts down to the user again.
   */
  private relayGone(l: Live, p: Pending, how: { by: "user" | "agent" | "auto"; answer: string } | undefined): void {
    const waiting = (r: Relay) => !!this.live.get(r.sessionId)?.pending.has(r.requestId);
    for (const r of p.relays ?? []) {
      const c = this.live.get(r.sessionId);
      const q = c?.pending.get(r.requestId);
      if (!c || !q?.heldFor) continue;
      clearTimeout(q.holdTimer);
      q.holdTimer = setTimeout(() => this.release(c, q, `its lead didn't pass it on within ${Math.round(LEAD_HOLD_MS / 60_000)} minutes of asking the user`), LEAD_HOLD_MS);
    }
    for (const x of this.relayers(l.rec.id)) {
      for (const q of [...x.pending.values()]) {
        if (!q.relays?.some((r) => r.sessionId === l.rec.id && r.requestId === p.requestId) || q.relays.some(waiting)) continue;
        console.log(`switchyard: closing ${this.title(x)}'s copy of ${this.title(l)}'s question, which ${how ? "was answered" : "ended"} there`);
        this.answer(x.rec.id, q.requestId, { answer: relayEndedNote(this.title(l), l.rec.id, how), wasFreeform: true }, "auto");
      }
    }
  }

  /** The canvases a session has open, as the user sees them. */
  private openCanvases(l: Live): { instanceId: string; title: string; url?: string }[] {
    return this.canvasList(l).filter((c) => c.url && !c.closed);
  }

  private entry(rec: SessionRecord): Live {
    let l = this.live.get(rec.id);
    if (!l) {
      l = { rec, reportTurn: !!rec.reportSince, turnSince: rec.reportSince, t: emptyTranscript("parked"), loaded: false, pending: new Map(), gen: 0, idleSince: lastWritten(historyFile(rec)), outbox: [], queuedImages: new Map(), landed: [], sent: [], sending: 0, shells: [], detached: [], todos: NO_TODOS, wakes: [], schedules: 0, scheduleEntries: [], outputTail: new Map(), shellOf: new Map() };
      this.live.set(rec.id, l);
      // No runtime has this session yet, so nothing from an earlier one is still waiting on the cloud.
      const cloud = cloudAllStopped(rec.cloud ?? []);
      if (cloud) this.store.updateSession(rec.id, { cloud });
      // A session moved in from a terminal, or recorded before models were kept, has its model only
      // in its history; read it from there rather than leave the picker to guess.
      if (!rec.model) {
        const live = l;
        lastModel(join(SESSION_STATE_DIR, rec.id, "events.jsonl")).then((c) => {
          if (!c?.model || live.rec.model) return;
          this.store.updateSession(rec.id, c);
          this.broadcast({ type: "session", session: this.summary(live) });
        }, () => {});
      }
    }
    return l;
  }

  private localOnly(l: Live, what: string): void {
    if (l.rec.remote) throw new Error(`${what} isn't available in a cloud session`);
  }

  private need(id: string): Live {
    const l = this.live.get(id);
    if (!l) throw new Error(`no session ${id}`);
    return l;
  }

  /**
   * The session's runtime side, resuming it if it's parked. `gen` is the session's generation when
   * the caller started; if the user stops or closes the session meanwhile, this throws Cancelled.
   */
  private async ensureLive(l: Live, gen = l.gen): Promise<CopilotSession> {
    while (!l.session) {
      if (l.gen !== gen) throw new Cancelled();
      l.starting ??= this.resumeLive(l).finally(() => { l.starting = undefined; });
      // A resume cancelled for an earlier generation just starts again for this one.
      try { await l.starting; } catch (e) { if (!(e instanceof Cancelled) && l.gen === gen) throw e; }
    }
    if (l.gen !== gen) throw new Cancelled();
    return l.session;
  }

  /**
   * `reattach` resumes a session the runtime still has open, after a broker restart. That takes no
   * memory, so it doesn't wait for any, and the session carries on with whatever it was doing.
   */
  private async resumeLive(l: Live, reattach = false, on?: CopilotClient): Promise<void> {
    const gen = l.gen;
    const check = () => { if (l.gen !== gen) throw new Cancelled(); };
    const stop = (l.stopStarting = new AbortController());
    l.reattaching = reattach;
    try {
      const olds = on ? [] : this.olds.map((o) => o.host.pid);
      const elsewhere = await openElsewhere(l.rec.id, olds);
      if (elsewhere) throw new Error(olds.includes(elsewhere) ? "this session is still open in a runtime being retired; it moves over once it's idle" : `this session is open in another Copilot process (pid ${elsewhere}); close it there first`);
      check();
      this.setStatus(l, "starting");
      // A cloud session takes no memory here.
      if (!reattach && !l.rec.remote) await this.admit(l, `${existsSync(eventsFile(l.rec.id)) ? "resume" : "start"} ${this.title(l)}`, stop.signal);
      check();
      // A window may have loaded the history already, as a parked session's, before this began.
      if (reattach) {
        await l.loading;
        l.loaded = false;
      }
      await this.loadHistory(l);
      check();
      // A request waiting on the user arrives as soon as the session is resumed, and an autopilot one is approved without asking.
      if (reattach && isMode(l.t.mode)) l.mode ??= l.t.mode;
      const effort = this.store.effort(l.rec.effortId);
      const sub = this.subscription();
      const staleName = !l.rec.named && namedAfterFirstPrompt(l.rec.title, l.t.firstPrompt) ? l.t.firstPrompt : undefined;
      // A worker's own folder may be a worktree that archiving has since removed.
      const cwd = l.rec.cwd && existsSync(l.rec.cwd) ? l.rec.cwd : effort?.dir ?? SRC;
      const opts = { ...this.config(cwd, sub.onEvent, staleName, effort && { effort, automation: !!l.rec.automation, sessionId: l.rec.id, unfiled: !!l.rec.unfiled }), ...(l.rec.model ? { model: l.rec.model } : {}), ...(l.rec.model || l.rec.effort || l.rec.context ? { inference: inference(l.rec) } : {}), ...(reattach ? { suppressResumeEvent: true } : {}) };
      // The runtime saves a session only once it has a message, so one that only ever ran a
      // command (or none) can't be resumed; it starts again under the same id.
      const saved = existsSync(join(SESSION_STATE_DIR, l.rec.id, "events.jsonl"));
      const client = on ?? (await this.runtime());
      check();
      const session = l.rec.remote
        ? await resumeCloud(client, l.rec.id, l.rec.remote, this.remoteHandlers(sub.onEvent)) as unknown as CopilotSession
        : saved ? await client.resumeSession(l.rec.id, opts) : await client.createSession({ ...opts, sessionId: l.rec.id });
      if (l.gen !== gen) {
        sub.drop();
        await session.disconnect().catch(() => {});
        throw new Cancelled();
      }
      sub.bind(l);
      if (l.rec.remote) this.store.updateSession(l.rec.id, { remote: { ...l.rec.remote, ...(session as unknown as RemoteSession).info } });
      l.onOld = on ? this.olds.find((o) => o.client === on) : undefined;
      await this.attach(l, session, reattach);
      if (l.rec.parkedByHand) this.store.updateSession(l.rec.id, { parkedByHand: undefined });
    } catch (e) {
      this.setStatus(l, "parked");
      if (l.rec.attached && !(on && l.rec.onOldRuntime)) this.store.updateSession(l.rec.id, { attached: undefined });
      throw e;
    } finally {
      if (l.stopStarting === stop) l.stopStarting = undefined;
      l.reattaching = undefined;
    }
  }

  /**
   * Routes a session's events to its entry from before the session is created or resumed, so its
   * startup events (model, canvases, MCP servers) aren't missed. Events wait for `bind` to name the
   * entry, and stop once the session is detached from it, or once `drop` says it never will be.
   */
  private subscription() {
    const owner = {};
    let target: Live | undefined;
    let early: any[] | undefined = [];
    return {
      onEvent: (e: any) => {
        if (!target) early?.push(e);
        else if (target.owner === owner) this.onEvent(target, e);
      },
      bind: (l: Live) => {
        target = l;
        l.owner = owner;
        for (const e of early?.splice(0) ?? []) this.onEvent(l, e);
      },
      drop: () => { early = undefined; },
    };
  }

  private running(l: Live): CopilotSession {
    if (!l.session) throw new Error("the session isn't running");
    return l.session;
  }

  private detach(l: Live): CopilotSession | undefined {
    const session = l.session;
    l.session = undefined;
    l.owner = undefined;
    l.onOld = undefined;
    if (l.rec.attached || l.rec.onOldRuntime) this.store.updateSession(l.rec.id, { attached: undefined, onOldRuntime: undefined });
    return session;
  }

  /** Starts the session another one asked for with create_session. */
  private async createChild(l: Live, req: any): Promise<{ sessionId: string }> {
    const parent = this.store.session(req.parentSessionId) ?? l.rec;
    // A child works in its parent's mode. The runtime starts it interactive, so a child of an
    // autopilot session would otherwise stop to ask about every path outside ~/src.
    const agentMode = this.live.get(parent.id)?.mode;
    // The runtime checks the new session got the model, effort and context tier it asked for.
    const child = await this.create(parent.effortId, { sessionId: req.newSessionId, parentId: req.parentSessionId, name: req.name, cwd: req.cwd, model: req.model, effort: req.reasoningEffort, context: req.contextTier, agentMode });
    const made = this.live.get(child.id)?.session;
    // createSession takes no provider, and the runtime fails the create unless the child runs the
    // exact provider/model pair it asked for. switchTo only finds the pair once the list is read.
    if (made && req.model && req.providerId) {
      await made.rpc.model.list({});
      await made.rpc.model.switchTo({ modelId: req.model, providerId: req.providerId });
    }
    if (agentMode) await made?.rpc.mode.set({ mode: agentMode }).catch(() => {});
    return { sessionId: child.id };
  }

  private async attach(l: Live, session: CopilotSession, reattach = false): Promise<void> {
    l.session = session;
    // Recorded so a broker that restarts knows to attach to it again.
    if (!l.rec.attached || l.rec.onOldRuntime !== l.onOld?.host.pid) this.store.updateSession(l.rec.id, { attached: true, onOldRuntime: l.onOld?.host.pid });
    await session.setSessionCreationHandler((req: any) => {
      const caller = req.parentSessionId ?? l.rec.id;
      this.createFailures.delete(caller);
      return this.createChild(l, req).catch((e) => {
        // The SDK and the runtime both replace a failed create's message with their own.
        this.createFailures.set(caller, e instanceof Error ? e.message : String(e));
        throw e;
      });
    });
    const named = l.rec.named && sessionName(l.rec.title);
    if (named) await session.rpc.name.set({ name: named }).catch(() => {});
    await this.manage(l, session);
    l.runtimeMode = await session.rpc.mode.get().then((m) => (isMode(m) ? m : undefined), () => undefined);
    // A resumed session starts in the runtime's default mode, whatever the user last chose.
    l.mode ??= isMode(l.t.mode) ? l.t.mode : l.runtimeMode;
    if (l.mode) await this.holdMode(l, session, l.mode).catch(() => {});
    // The runtime keeps one copy of the instructions for every session it hosts, so a session
    // started or resumed after they changed would get the old ones.
    l.reloadDue = undefined;
    if (this.setupChanged.size) await this.reload(l, session, this.setupChanged);
    if (l.session !== session) return;
    if (reattach) {
      await this.settleReattached(l, session);
      this.catchUpReports(l);
    } else {
      requestEnded(l.t);
      this.setStatus(l, l.pending.size ? "waiting" : "idle");
    }
    this.refreshSchedules(l).catch(() => {});
    // A green one with nothing to compare against went green before rewatchGreenPrs could note where it stood.
    if (watching(l.rec.prWatch) || (l.rec.prWatch?.state === "complete" && !l.rec.prWatch.pulse)) this.keepPrWatch(l).catch((e) => console.error(`switchyard: couldn't restart ${this.title(l)}'s PR watcher: ${e.message}`));
  }

  /**
   * A reattached session's history says what it was doing when the log was read; the runtime says
   * whether it's still at it. Its queued messages and background shells are read from the runtime too.
   * The runtime doesn't count an agent whose turn is over as processing, though attached shells and
   * sub-agents it left running hold off its session.idle, so those still mean it's running.
   */
  private async settleReattached(l: Live, session: CopilotSession): Promise<void> {
    const [processing, tasks] = await Promise.all([
      session.rpc.metadata.isProcessing().then((r) => r.processing, () => false),
      session.rpc.tasks.list().then((r) => r.tasks as any[], () => []),
    ]);
    const running = tasks.filter((t) => t.status === "running");
    const agents = new Set(running.filter((t) => t.type === "agent" && t.toolCallId).map((t) => String(t.toolCallId)));
    const waitsOnWork = !processing && (agents.size > 0 || running.some((t) => t.type === "shell" && t.attachmentMode === "attached"));
    if (!processing) {
      requestEnded(l.t);
      for (const id of l.t.subagents) if (!agents.has(id)) l.t.subagents.delete(id);
      for (const item of l.t.items) if (item.status === "running" && !(item.kind === "subagent" && agents.has(item.id.slice(3)))) item.status = undefined;
    }
    if (waitsOnWork) l.t.mainDone = true;
    this.setStatus(l, l.pending.size ? "waiting" : processing || waitsOnWork ? "running" : "idle");
    // Windows that showed it before the history was read again fetch it afresh.
    this.broadcast({ type: "reset", sessionId: l.rec.id });
    await Promise.all([this.refreshOutbox(l), this.refreshShells(l)]).catch(() => {});
  }

  private async holdMode(l: Live, session: CopilotSession, mode: AgentMode): Promise<void> {
    if (l.runtimeMode === mode) return;
    await session.rpc.mode.set({ mode });
    l.runtimeMode = mode;
  }

  /** Lets the session create sessions of its own, in its effort's folder, unless it's too deep. */
  private async manage(l: Live, session: CopilotSession): Promise<void> {
    const canSpawn = this.depth(l.rec) < MAX_DEPTH;
    await session.rpc.management.configure({ enabled: true, cwd: this.store.effort(l.rec.effortId)?.dir ?? SRC, hasCreateHandler: canSpawn, tools: { create: canSpawn } });
  }

  private async refreshShells(l: Live): Promise<void> {
    // Only shells known before the list was read can be missing from it for having ended.
    const known = new Set((l.rec.cloud ?? []).flatMap((t) => (t.shellId ? [t.shellId] : [])));
    const running = l.session ? ((await l.session.rpc.tasks.list()).tasks as any[]).filter((t) => t.type === "shell" && t.status === "running") : [];
    const ids = new Set(running.map((t) => String(t.id)));
    this.setCloud(l, cloudShellsEnded(l.rec.cloud ?? [], (id) => known.has(id) && !ids.has(id)));
    const label = (t: any): string => t.description || t.command;
    const shells = running.filter((t) => t.attachmentMode === "attached").map(label);
    const detached = running.filter((t) => t.attachmentMode !== "attached").map(label);
    if (shells.join("\n") === l.shells.join("\n") && detached.join("\n") === l.detached.join("\n")) return;
    l.shells = shells;
    l.detached = detached;
    this.keepWarm(l);
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  private refreshTodos(l: Live): void {
    l.todosRetry?.();
    l.todosRetry = readTodosRetrying(join(SESSION_STATE_DIR, l.rec.id, "session.db"), (todos) => {
      if (JSON.stringify(todos) === JSON.stringify(l.todos)) return;
      l.todos = todos;
      this.broadcast({ type: "session", session: this.summary(l) });
    });
  }

  /**
   * Sends the session's summary once its turn has settled, if what it waits on or whether a model
   * turn is live changed since the last one sent. While the agent works, one turn ends and the next
   * starts within milliseconds, so sending at once would flash "waiting" between them.
   */
  private settleWaiting(l: Live): void {
    clearTimeout(l.waitTimer);
    l.waitTimer = setTimeout(() => {
      if (waitKey(l) !== l.waitShown) this.broadcast({ type: "session", session: this.summary(l) });
    }, 300);
  }

  private onEvent(l: Live, e: any): void {
    // A question ends when the session goes idle, or when the runtime says it's settled (answered
    // elsewhere, timed out, or cancelled with its turn).
    if (e.type === "session.idle" && !e.agentId) this.dropPending(l, () => true);
    if (["user_input.completed", "elicitation.completed", "exit_plan_mode.completed", "permission.completed"].includes(e.type)) this.dropPending(l, (p) => !!p.runtimeId && p.runtimeId === e.data?.requestId);
    // The SDK hands Switchyard a form without its id, just before this event announces it.
    if (e.type === "elicitation.requested") {
      const form = [...l.pending.values()].find((p) => p.kind === "form" && !p.runtimeId);
      if (form) form.runtimeId = e.data?.requestId;
    }
    if (e.type === "permission.requested" && !e.data?.resolvedByHook) {
      const tool = e.data?.permissionRequest?.toolCallId;
      const asked = [...l.pending.values()].find((p) => p.kind === "permission" && !p.runtimeId && (!tool || !p.toolCallId || p.toolCallId === tool));
      if (asked) asked.runtimeId = e.data?.requestId;
    }
    if (e.type === "session.mode_changed" && isMode(e.data?.newMode)) l.mode = l.runtimeMode = e.data.newMode;
    if (e.type === "user.message" && !e.agentId && isMode(e.data?.agentMode)) {
      l.mode = e.data.agentMode;
      if (l.session) this.holdMode(l, l.session, e.data.agentMode).catch(() => {});
    }
    if (e.type === "subagent.completed" || e.type === "subagent.failed" || e.data?.kind?.type === "agent_idle") l.subagentEndedAt = Date.now();
    let resultChanged = false;
    if (!e.agentId && e.type === "session.info" && e.data?.infoType === "background_completion_deferred") {
      if (!l.resultWaiting) l.resultHandled = false;
      l.resultWaiting = String(e.data.message || "Background work finished.");
      resultChanged = true;
    }
    if (!e.agentId && e.type === "session.info" && (e.data?.infoType === "pr_auto" || e.data?.infoType === "pr_auto_state") && l.rec.prWatch) this.refreshPrWatch(l).catch(() => {});
    // A check-back counts as in flight until its turn ends, since its message lands before the turn starts.
    if (!e.agentId && e.type === "assistant.turn_end") {
      l.turnEndedAt = Date.now();
      l.checkingBack = false;
    }
    if (!e.agentId && e.type === "user.message" && !String(e.data?.content ?? "").startsWith(CHECK_BACK_PREFIX)) l.waitSince = undefined;
    if (!e.agentId && (e.type === "user.message" || e.type === "assistant.turn_start")) {
      l.waking = false;
      if (l.resultWaiting) {
        l.resultWaiting = undefined;
        resultChanged = true;
      }
    }
    const before = l.t.status;
    l.arrived?.push(e);
    if (e.type === "user.message" && e.data?.messageId) {
      l.queuedImages.delete(e.data.messageId);
      // A delivered message's send time would otherwise match a later message with the same text.
      l.sent = l.sent.filter((s) => s.messageId !== e.data.messageId);
    }
    if (!e.agentId && ["user.message", "assistant.turn_start", "session.idle", "session.error"].includes(e.type)) l.turnPending = false;
    const ch = apply(l.t, e);
    if (ch.items.length) this.broadcast({ type: "items", sessionId: l.rec.id, items: ch.items });
    if (ch.agent) this.broadcast({ type: "items", sessionId: `${l.rec.id}/${ch.agent.id}`, items: ch.agent.items });
    if (e.type === "tool.execution_complete") this.linkCreatedPrs(l, e.data?.toolCallId);
    this.trackCloud(l, e);
    if (e.type === "user.message" && !l.rec.title && l.t.firstPrompt) this.store.updateSession(l.rec.id, { title: l.t.firstPrompt });
    const arrived = e.type === "user.message" ? l.outbox.findIndex((o) => o.delivery === "next" && o.text === e.data?.content) : -1;
    if (arrived >= 0) {
      l.landed.push(l.outbox[arrived].text);
      l.outbox = l.outbox.filter((_, i) => i !== arrived);
      this.broadcast({ type: "session", session: this.summary(l) });
    }
    // The queue moves as messages land and turns end; one read shortly after covers a burst of events.
    if (l.outbox.length && ["user.message", "assistant.turn_start", "assistant.turn_end", "session.idle"].includes(e.type)) {
      clearTimeout(l.outboxTimer);
      l.outboxTimer = setTimeout(() => this.refreshOutbox(l).catch(() => {}), 150);
    }
    if (["session.background_tasks_changed", "assistant.turn_end", "session.idle"].includes(e.type)) this.refreshShells(l).catch(() => {});
    if (!e.agentId && ["assistant.turn_end", "session.idle"].includes(e.type) || ch.todos) this.refreshTodos(l);
    if (!e.agentId && ["user.message", "assistant.turn_start", "assistant.turn_end", "session.idle"].includes(e.type)) this.settleWaiting(l);
    // A scheduled prompt arrives as a user message, and a one-off /after is gone once it has.
    if (!e.agentId && ["user.message", "session.idle"].includes(e.type)) this.refreshSchedules(l).catch(() => {});
    if (!e.agentId && filingDue(e.type, l.rec.fileTo)) setTimeout(() => this.fileNow(l, e.type !== "session.idle"), 0);
    // Any message but the handover request and the seed (the user, a lead, a schedule, a watch) is
    // work to do, so the fresh start gives way and this turn counts like any other: it may have landed mid-turn.
    const gaveWay = !!l.freshing && !e.agentId && e.type === "user.message" && !String(e.data?.content ?? "").startsWith(FRESH_PREFIX)
      && !["session-memory-rollover", "autopilot"].includes(e.data?.source) && !e.data?.isAutopilotContinuation;
    if (gaveWay) l.freshing = false;
    if ((!e.agentId && e.type === "assistant.turn_start" && !(l.freshing && !l.reportTurn)) || gaveWay) {
      if (!l.reportTurn) l.turnSince = e.timestamp ?? new Date().toISOString();
      l.reportTurn = true;
      if (l.rec.reportSince !== l.turnSince) this.store.updateSession(l.rec.id, { reportSince: l.turnSince });
    }
    if (!e.agentId && e.type === "session.idle") l.relaying = undefined;
    if (!e.agentId && e.type === "session.idle") this.passHeld(l);
    if (!e.agentId && e.type === "session.idle" && l.t.autopilotPaused) this.checkPause(l);
    // The watcher may say nothing once the session merges the PR itself.
    if (!e.agentId && e.type === "session.idle" && watching(l.rec.prWatch)) describe(l.rec.prWatch!.url, true).then(async (pr) => { if (pr.done) await this.stopPrWatch(l.rec.id); else await this.refreshPrWatch(l); }).catch(() => {});
    const adoptNote = !e.agentId && e.type === "session.idle" && l.t.status === "idle" ? this.adoptStray(l) : undefined;
    if (!e.agentId && e.type === "session.idle" && (l.reportTurn || adoptNote)) this.reportTurnEnd(l, adoptNote);
    if (e.type === "session.title_changed" && l.t.title && !l.rec.named) this.store.updateSession(l.rec.id, { title: l.t.title });
    if (l.pending.size && l.t.status !== "waiting") l.t.status = "waiting";
    if (l.t.status !== before && (l.t.status === "idle" || l.t.status === "failed")) l.idleSince = Date.now();
    if (l.t.status !== before) this.trackWait(l, before);
    if (l.t.status === "failed" && before !== "failed") this.releaseHeldFor(l.rec.id, "its lead failed");
    // Keep the session's model on record, so it's known after a restart without reading history.
    if (["session.start", "session.resume", "session.model_change"].includes(e.type) && l.t.model) {
      const c = { model: l.t.model, effort: l.t.effort, context: l.t.context };
      if (c.model !== l.rec.model || c.effort !== l.rec.effort || c.context !== l.rec.context) this.store.updateSession(l.rec.id, c);
    }
    if (l.t.status === "idle" && before !== "idle") {
      this.settle(l);
      this.reloadIfQuiet(l).catch(() => {});
      this.refreshName(l).catch((err) => console.error(`switchyard: couldn't check ${this.title(l)}'s name: ${err.message}`));
    }
    if (resultChanged || l.t.status !== before) this.wakeOrNotify(l);
    this.keepWarm(l);
    if (ch.summary || resultChanged || l.t.status !== before) this.broadcast({ type: "session", session: this.summary(l) });
    // Any finished turn stays marked until it's opened, so its last reply can't get lost among idle sessions.
    if (ch.attention === "done" && !this.worksForLead(l) && !l.freshing) this.markUnread(l);
    if (ch.attention && !(ch.attention === "done" && (this.quiet(l) || l.freshing))) this.alert(l, ch.attention);
    // The request is over once the status settles idle; in autopilot an idle between its turns isn't that.
    if (l.t.status === "idle" && before !== "idle") {
      if (l.freshing) l.freshing = false;
      // Reports and wakes due at the end go out first; a fresh start waits for a quiet moment after them.
      else setTimeout(() => this.startFresh(l), 1000);
    }
  }

  /** Asks an idle session whose context is heavy for a handover, which its fresh_context call starts the new window with. */
  private startFresh(l: Live): void {
    const session = l.session;
    const reason = heavy(l.t.contextUse, l.t.compactions ?? 0);
    const due = !!session && !l.rec.closedAt && !l.rec.remote && freshDue({
      on: this.store.settings().freshContext,
      status: l.t.status,
      asking: l.pending.size > 0,
      incoming: l.outbox.length > 0 || !!l.turnPending || !!l.waking || !!l.checkingBack || !!l.resultWaiting || l.sending > 0 || !!l.rec.heldReports?.length,
      working: l.t.subagents.size > 0 || l.shells.length > 0,
      filing: !!l.rec.fileTo,
      askedAt: l.freshAskedAt,
    }, reason);
    if (!due) return;
    l.freshing = true;
    l.freshAskedAt = Date.now();
    console.log(`switchyard: asking ${this.title(l)} for a handover to start fresh: ${reason}`);
    session!.send({ prompt: freshRequest(reason!), mode: "enqueue", agentMode: l.mode ?? "autopilot", source: "system" } as any)
      .catch((e: any) => { l.freshing = false; console.error(`switchyard: couldn't ask ${this.title(l)} for a handover: ${e.message}`); });
  }

  /** Lets a session Switchyard asked for a handover clear its context, seeding the new window with Switchyard's record of the conversation. */
  private freshTool() {
    return defineTool("fresh_context", {
      description: "Start this conversation over with a fresh context window, carrying your handover into it. Only when a Switchyard message asks you to; it errors otherwise.",
      parameters: { type: "object", properties: { handover: { type: "string", description: "What you were doing, what's next, and anything you know that isn't recorded elsewhere" } }, required: ["handover"] },
      skipPermission: true,
      handler: async (args: { handover: string }, inv: { sessionId: string }) => {
        const l = this.need(inv.sessionId);
        if (!l.freshing || !l.session) throw new Error("Switchyard hasn't asked this conversation to start fresh.");
        const handover = String(args.handover ?? "").trim();
        if (!handover) throw new Error("Write the handover: what you were doing, what's next, and anything not recorded elsewhere.");
        const cleared = await l.session.rpc.history.clearContext({ prompt: await this.freshSeedFor(l, handover) });
        console.log(`switchyard: ${this.title(l)} started fresh, clearing ${cleared.messagesCleared} messages`);
        return `Cleared ${cleared.messagesCleared} messages. The new window starts with your handover.`;
      },
    });
  }

  private async freshSeedFor(l: Live, handover: string): Promise<string> {
    const id = l.rec.id;
    const effort = goalEffortOf(l.rec, this.store.efforts());
    await this.refreshMade().catch(() => {});
    const convs = this.convs();
    const helpers = [...this.live.values()].filter((c) => !c.rec.closedAt && creatorId(c.rec) === id);
    return freshSeed({
      sessionId: id,
      historyFile: historyFile(l.rec),
      topic: l.rec.topic,
      goal: effort && tracksGoals(effort) ? goalState(effort, this.decisionsShown(effort, id)) : undefined,
      made: madeBy(id, convs, this.allMade(convs)).slice(0, 30),
      helpers: helpers.map((c) => ({ id: c.rec.id, link: mdLink(this.title(c), c.rec.id), status: c.t.intent ? `${c.t.status}, ${c.t.intent}` : c.t.status })),
      schedules: l.scheduleEntries.map((e) => scheduleLabel(e)),
      watches: this.watches.of(id).map((w) => ({ name: w.name, command: w.command, everyMin: Math.round(w.everyMs / 60_000) })),
      handover,
    });
  }

  /** Starts a watch for a session, in its working folder, and returns its first run. */
  async addWatch(id: string, body: { name?: string; command?: string; every?: string | number; wake?: string; until?: string }) {
    const l = this.need(id);
    if (l.rec.closedAt) throw new Error("that session is closed");
    const everyMs = parseEvery(body.every ?? "");
    if (!everyMs) throw new Error('"every" must be an interval like "5m" or "1h"');
    if (body.wake && !["change", "details", "failure"].includes(body.wake)) throw new Error('"wake" must be "change", "details" or "failure"');
    const effort = this.store.effort(l.rec.effortId);
    const cwd = l.rec.cwd && existsSync(l.rec.cwd) ? l.rec.cwd : effort?.dir ?? SRC;
    const { watch, run } = await this.watches.add({ sessionId: id, name: body.name ?? "", command: String(body.command ?? ""), cwd, everyMs, wake: body.wake as Watch["wake"] | undefined, until: body.until });
    console.log(`switchyard: ${this.title(l)} started watch ${watch.name} every ${Math.round(watch.everyMs / 60_000)}m`);
    return { watch: watchView(watch), output: run.output };
  }

  /**
   * A watch has news: the session gets it as a system message, resuming first if it was parked. A
   * question waiting on the user would keep the session from reading it, so the user hears too.
   */
  private async wakeForWatch(w: Watch, message: string, failed: boolean): Promise<boolean> {
    const l = this.live.get(w.sessionId);
    if (!l || l.rec.closedAt) return false;
    console.log(`switchyard: watch ${w.name} woke ${this.title(l)}`);
    if (this.asking(l).length) this.alert(l, failed ? "failed" : "result", `${w.name}: ${w.status ?? "changed"}`);
    await this.resume(l.rec.id);
    await l.session!.send({ prompt: message, mode: "enqueue", agentMode: l.mode ?? "autopilot", source: "system" } as any);
    return true;
  }

  /** A Slack thread or Notebook doc the user shares in a session joins its effort's links, so the effort home lists it. */
  private keepSharedDocs(l: Live, text: string): void {
    const effort = this.store.effort(l.rec.effortId);
    if (!effort || !tracksGoals(effort)) return;
    const kept = sharedDocs(text).filter((url) => this.store.keepLink(effort.id, url, { sessionId: l.rec.id }));
    if (kept.length) this.broadcast({ type: "effort", effort });
  }

  /** A PR a session opens joins its effort's links, so the board tracks it without the user. */
  private linkCreatedPrs(l: Live, toolCallId: string): void {
    const item = l.t.byId.get(toolCallId);
    const effort = this.store.effort(l.rec.effortId);
    if (!item || !effort) return;
    const fresh = createdPrs(item.detail, item.text).filter((u) => !effort.links.includes(u));
    if (!fresh.length) return;
    const updated = this.store.updateEffort(effort.id, { links: [...effort.links, ...fresh] });
    this.broadcast({ type: "effort", effort: updated });
  }

  /**
   * Reads the state of the PRs each open conversation made that aren't done yet. A conversation whose
   * last moving part was a PR that just merged or closed is marked unread, so it's read before it's done.
   */
  private async pollPrs(read = prSteps, clean = tidy): Promise<void> {
    const convs = this.convs();
    // Filtered before madeBy drops repeats, so a link pasted into the top doesn't hide the helper's PR.
    const prs = this.allMade(convs).filter((m) => m.kind === "pr" && m.how === "made");
    const tops = this.tops();
    const own = new Map([...new Set(tops.values())].map((id) => [id, madeBy(id, convs, prs).map((m) => m.url)]));
    // A PR closed without merging can reopen, so only a merged one is never asked about again.
    const urls = [...new Set([...own.values()].flat())].filter((u) => this.prs.get(u)?.next !== "merged");
    if (urls.length) for (const [u, s] of await read(urls)) this.prs.set(u, s);
    for (const [id, list] of own) {
      // One GitHub hasn't answered for yet may still be open.
      const next = list.flatMap((u) => { const s = this.prs.get(u); return !s ? ["state unknown"] : !s.done ? [s.next] : []; });
      if (next.join("\n") === (this.convPrs.get(id) ?? []).join("\n")) continue;
      const l = this.live.get(id)!;
      const wasLive = this.conversationOf(l, tops)?.live;
      this.convPrs.set(id, next);
      if (wasLive && !this.conversationOf(l, tops)?.live) this.store.updateSession(id, { unread: true });
      this.broadcast({ type: "session", session: this.summary(l, tops) });
    }
    if (this.store.settings().cleanUpWorktrees) for (const [id, list] of own) {
      if (list.length && list.every((u) => this.prs.get(u)?.done)) await this.tidyWorktrees(id, list, tops, clean);
    }
  }

  /**
   * Removes the worktrees of a conversation's PR branches once every one of its PRs is done, while
   * nothing in it is working, and notes in its transcript what went and what stayed. Each set of PRs
   * is tidied once, or again after a failed PR lookup.
   */
  private async tidyWorktrees(id: string, urls: string[], tops: Map<string, string>, clean: typeof tidy): Promise<void> {
    const key = [...urls].sort().join(" ");
    const l = this.live.get(id);
    if (!l || l.rec.tidiedFor === key || this.tidying.has(id)) return;
    if ([...tops].some(([sid, top]) => top === id && this.live.has(sid) && busy(this.part(this.live.get(sid)!)))) return;
    // Read each time cleanup checks, since a session can start in a worktree while it runs.
    const cwds = () => [
      ...[...this.live.values()].filter((x) => !x.rec.closedAt).map((x) => x.rec.cwd ?? this.store.effort(x.rec.effortId)?.dir ?? SRC),
      ...this.externals.filter((e) => e.live && e.cwd).map((e) => e.cwd),
    ];
    let failed = false;
    const lookup = (url: string) => lookupPr(url).catch((e) => { failed = true; throw e; });
    this.tidying.add(id);
    const { removed, kept } = await clean(urls, { lookupPr: lookup, src: SRC, protect: { inside: [COPILOT_HOME, STATE_DIR, EFFORTS_DIR], contain: [HOME, SRC], under: join(SRC, "worktrees"), get cwds() { return cwds(); }, locked: true } })
      .finally(() => this.tidying.delete(id));
    for (const c of removed) console.log(`switchyard: removed worktree ${c.path} (${c.url} ${c.prState.toLowerCase()}) for ${this.title(l)}${c.reason ? `; ${c.reason}` : ""}`);
    for (const c of kept) console.log(`switchyard: kept worktree ${c.path} for ${this.title(l)}: ${c.reason}`);
    // After a failed lookup only what went is noted now; the retry notes what stays. One a session
    // works in is tried again once it's done, without noting the same thing twice.
    const text = tidyNote(removed, failed ? [] : kept);
    const retry = failed || kept.some((c) => c.reason === "a session works in it");
    const said = l.rec.notices?.findLast((n) => n.id.startsWith("tidy-"))?.text;
    const fresh = !!text && text !== said;
    const notices = fresh ? [...l.rec.notices ?? [], { id: `tidy-${Date.now()}`, ts: new Date().toISOString(), text }] : l.rec.notices;
    this.store.updateSession(id, { ...(retry ? {} : { tidiedFor: key }), ...(notices ? { notices } : {}) });
    if (fresh && l.loaded) this.broadcast({ type: "items", sessionId: id, items: [addNotice(l.t, notices!.at(-1)!)] });
  }

  private convs(): Conv[] {
    return this.store.sessions().map((rec) => ({ ...rec, title: this.live.has(rec.id) ? this.title(this.live.get(rec.id)!) : rec.display ?? rec.title ?? rec.id }));
  }

  private allMade(convs: Conv[]): Made[] {
    const scanned = convs.flatMap((c) => this.madeIndex.of(c.id));
    const known = new Set(scanned.map((m) => m.url));
    // Archived efforts count too, since search covers closed conversations.
    const efforts = [...new Set(convs.map((c) => c.effortId))].flatMap((id) => this.store.effort(id) ?? []);
    return [...scanned, ...efforts.flatMap((e) => effortLinks(e, convs, known))];
  }

  /** Reads new history into the made index, updates the counts sessions show, and names untitled PRs and issues. */
  private async refreshMade(): Promise<void> {
    await this.madeIndex.refresh(this.store.sessions().map((rec) => ({ id: rec.id, file: historyFile(rec) })));
    const convs = this.convs();
    const before = this.madeCounts;
    this.madeCounts = madeCounts(convs, this.allMade(convs));
    for (const [id, l] of this.live) if ((this.madeCounts.get(id) ?? 0) !== (before.get(id) ?? 0)) this.broadcast({ type: "session", session: this.summary(l) });
    this.naming ??= this.nameMade().finally(() => { this.naming = undefined; });
  }

  /**
   * Asks GitHub for the titles of PRs and issues the index has none for, so search can match them. A
   * failed lookup is asked again next time; refs() remembers links GitHub says don't exist.
   */
  private async nameMade(): Promise<void> {
    const untitled = this.madeIndex.untitled();
    for (let i = 0; i < untitled.length; i += 50) {
      for (const r of await refs(untitled.slice(i, i + 50))) this.madeIndex.title(r.url, r.title);
    }
  }

  /** What a conversation and its helpers made, with each PR's and issue's state, and checks for open PRs. */
  async made(id: string, fresh = false): Promise<{ made: Made[] }> {
    if (!this.store.session(id)) throw new Error(`no session ${id}`);
    await this.refreshMade();
    const convs = this.convs();
    const list = madeBy(id, convs, this.allMade(convs));
    const gh = list.filter((m) => m.kind === "pr" || m.kind === "issue");
    const states = new Map((await refs(gh.map((m) => m.url))).map((r) => [r.url, r]));
    const made = await Promise.all(list.map(async (m) => {
      const r = states.get(m.url);
      if (!r) return m;
      this.madeIndex.title(m.url, r.title);
      const base = { ...m, title: m.title ?? r.title, state: r.state, draft: r.draft };
      if (m.kind !== "pr" || r.state !== "OPEN") return { ...base, ...(r.state ? nextStep({ ...base, kind: r.kind }) : {}) };
      const { body: _b, url: _u, kind: _k, ...info } = await describe(m.url, fresh);
      return { ...base, ...info, title: base.title };
    }));
    return { made };
  }

  /** Conversations, open and closed, and what they made, matching a query. */
  async search(q: string): Promise<{ hits: ReturnType<typeof searchMade> }> {
    await this.refreshMade();
    const convs = this.convs();
    return { hits: searchMade(q, convs, this.allMade(convs)) };
  }

  /** Notes cloud task URLs in tool output, and when the tool call or shell that printed each ends. */
  private trackCloud(l: Live, e: any): void {
    const d = e.data ?? {};
    const tasks = () => l.rec.cloud ?? [];
    const now = e.timestamp ?? new Date().toISOString();
    if (e.type === "tool.shell_output" && d.toolCallId && typeof d.text === "string") {
      const text = (l.outputTail.get(d.toolCallId) ?? "") + d.text;
      l.outputTail.delete(d.toolCallId);
      l.outputTail.set(d.toolCallId, text.slice(-200));
      if (l.outputTail.size > 50) l.outputTail.delete(l.outputTail.keys().next().value!);
      this.setCloud(l, noteCloudTasks(tasks(), cloudTaskUrls(text, true), d.toolCallId, now, l.shellOf.get(d.toolCallId)));
    }
    if (e.type === "tool.execution_progress" && d.toolCallId) this.setCloud(l, noteCloudTasks(tasks(), cloudTaskUrls(d.progressMessage), d.toolCallId, now));
    if (e.type === "tool.execution_complete" && d.toolCallId) {
      const r = d.result ?? {};
      const shellId = typeof r.structuredContent?.shellId === "string" ? r.structuredContent.shellId : undefined;
      if (shellId) {
        l.shellOf.set(d.toolCallId, shellId);
        if (l.shellOf.size > 200) l.shellOf.delete(l.shellOf.keys().next().value!);
      }
      const output = [r.content, r.detailedContent, l.outputTail.get(d.toolCallId)].filter((x) => typeof x === "string").join("\n");
      this.setCloud(l, noteCloudTasks(tasks(), cloudTaskUrls(output), d.toolCallId, now, shellId));
      this.setCloud(l, cloudToolDone(tasks(), d.toolCallId, shellId));
      if (shellId && tasks().some((t) => t.running && t.shellId === shellId)) this.refreshShells(l).catch(() => {});
    }
    const kind = e.type === "system.notification" ? d.kind : undefined;
    if (kind && (kind.type === "shell_completed" || kind.type === "shell_detached_completed")) this.setCloud(l, cloudShellsEnded(tasks(), (id) => id === kind.shellId));
  }

  private setCloud(l: Live, next: CloudTask[] | undefined): void {
    if (!next) return;
    this.store.updateSession(l.rec.id, { cloud: next.length ? next : undefined });
    this.broadcast({ type: "session", session: this.summary(l) });
    this.checkCloud(l);
  }

  /** Cloud task URLs being looked up on GitHub, so each is asked about once at a time. */
  private cloudLookups = new Set<string>();

  /** Asks GitHub about the session's cloud tasks it hasn't confirmed yet, and drops any it doesn't have. */
  private checkCloud(l: Live): void {
    if (!this.client) return;
    for (const t of cloudToCheck(l.rec.cloud ?? [])) {
      const key = `${t.url} ${t.running}`;
      if (this.cloudLookups.has(key)) continue;
      this.cloudLookups.add(key);
      cloudTaskExists(this.client, cloudTaskId(t.url))
        .then((exists) => this.setCloud(l, cloudChecked(l.rec.cloud ?? [], t.url, t.running, exists)))
        .catch(() => {})
        .finally(() => this.cloudLookups.delete(key));
    }
  }

  /**
   * Frees a parked session's rows, images and sub-agent transcripts, keeping what its summary
   * shows. The next look replays them from disk, with anything run in a terminal meanwhile.
   */
  private unload(l: Live): void {
    const { status, title, firstPrompt, model, effort, context, canvases, mcp } = l.t;
    l.t = { ...emptyTranscript(status), title, firstPrompt, model, effort, context, canvases, mcp };
    l.loaded = false;
  }

  private async loadHistory(l: Live): Promise<void> {
    if (l.loaded) return;
    l.loading ??= (async () => {
      l.arrived = [];
      const t = await replay(historyFile(l.rec));
      // A session the runtime still has open may be mid-turn, which its history shows as it stands.
      const open = !!l.session || !!l.reattaching;
      t.status = l.session ? l.t.status : l.reattaching ? t.status : l.t.status === "recovering" ? "recovering" : "parked";
      if (!open) { t.subagents.clear(); t.turnLive = false; }
      for (const item of t.items) if (item.status === "running" && !open) item.status = undefined;
      // Rows are keyed by id, so an event the replay also read just updates its row again.
      for (const e of l.arrived) apply(t, e);
      for (const n of l.rec.notices ?? []) addNotice(t, n);
      l.t = t;
      l.loaded = true;
      this.refreshTodos(l);
    })().finally(() => { l.loading = l.arrived = undefined; });
    await l.loading;
  }

  private record(l: Live, kind: "task" | "steer" | "queued" | "followup" | "answer" | "agent-answer", text: string): void {
    this.metrics.add({ sessionId: l.rec.id, effortId: l.rec.effortId, kind, text });
    this.broadcast({ type: "metrics", ...this.metrics.tallies() });
  }

  /** Marks the first finished turn, so one-shot never counts a session that's still working. */
  private settle(l: Live): void {
    if (!this.metrics.hasTask(l.rec.id) || this.metrics.has(l.rec.id, "settled")) return;
    this.metrics.add({ sessionId: l.rec.id, effortId: l.rec.effortId, kind: "settled" });
    this.broadcast({ type: "metrics", ...this.metrics.tallies() });
  }

  /** Times each stretch a session spends waiting on the user. */
  private trackWait(l: Live, before: Status): void {
    const now = l.t.status;
    if (now === "waiting" && before !== "waiting") l.waitingSince = Date.now();
    if (before === "waiting" && now !== "waiting" && l.waitingSince) {
      this.metrics.add({ sessionId: l.rec.id, effortId: l.rec.effortId, kind: "wait", waitMs: Date.now() - l.waitingSince });
      l.waitingSince = undefined;
      this.broadcast({ type: "metrics", ...this.metrics.tallies() });
    }
  }

  private setStatus(l: Live, s: Status): void {
    if (l.t.status === s) return;
    const before = l.t.status;
    l.t.status = s;
    // A parked session, or a crashed runtime, drops anything it hadn't delivered yet.
    if (s === "parked" || s === "recovering") { l.outbox = []; l.queuedImages.clear(); l.sent = []; l.turnPending = false; l.shells = []; l.detached = []; l.resultWaiting = undefined; l.waking = false; l.checkingBack = false; l.freshing = false; this.setCloud(l, cloudAllStopped(l.rec.cloud ?? [])); }
    this.trackWait(l, before);
    this.keepWarm(l);
    if (s === "idle" || s === "failed") l.idleSince = Date.now();
    if (s === "failed") this.releaseHeldFor(l.rec.id, "its lead failed");
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /**
   * Parks sessions idle for PARK_AFTER_MS. While memory is tight it also parks the session idle
   * longest (after at least two minutes) on each pass, until memory recovers.
   * A session with /every or /after schedules isn't parked for being idle: its timers run in the
   * runtime, so parking stops them, and a resume restarts each one's full interval.
   */
  private async autoPark(): Promise<void> {
    const parkable = [...this.live.values()]
      .filter((l) => l.session && (l.t.status === "idle" || l.t.status === "failed") && !l.pending.size && !l.t.subagents.size && !l.turnPending && !l.shells.length && !l.detached.length && !l.resultWaiting)
      .sort((a, b) => a.idleSince - b.idleSince);
    const scheduled = new Set<Live>();
    // Checked again after each wait, since a message sent meanwhile makes the session active.
    const idleFor = (l: Live, ms: number) => Date.now() - l.idleSince > ms;
    for (const l of parkable) {
      if (!idleFor(l, PARK_AFTER_MS)) continue;
      if (await this.hasSchedules(l)) { scheduled.add(l); continue; }
      if (idleFor(l, PARK_AFTER_MS)) await this.park(l.rec.id).catch(() => {});
    }
    // Parking a cloud session frees no memory here.
    const old = parkable.filter((l) => l.session && !l.rec.remote && idleFor(l, 2 * 60_000));
    const oldest = old.find((l) => !scheduled.has(l)) ?? old[0];
    if (!this.resources.current.ok && oldest) {
      const note = scheduled.has(oldest) || (await this.hasSchedules(oldest)) ? "; its scheduled prompts stop until it resumes" : "";
      if (!idleFor(oldest, 2 * 60_000)) return;
      console.log(`switchyard: memory tight (pressure level ${this.resources.current.level}, ${this.resources.current.availablePct}% available), parking ${this.title(oldest)}${note}`);
      await this.park(oldest.rec.id).catch(() => {});
    }
  }

  /**
   * Instruction, skill or hook files changed on disk. Live sessions load them again now if they're
   * idle, or once they next are; parked ones load them when they resume.
   */
  private reloadSetup(parts: SetupPart[]): void {
    console.log(`switchyard: ${parts.join(", ")} changed on disk; open sessions load them again once idle`);
    for (const p of parts) this.setupChanged.add(p);
    for (const l of this.live.values()) {
      if (!l.session) continue;
      for (const p of parts) (l.reloadDue ??= new Set()).add(p);
      this.reloadIfQuiet(l).catch(() => {});
    }
  }

  private async reloadIfQuiet(l: Live): Promise<void> {
    const session = l.session;
    if (!session || !l.reloadDue?.size || l.t.status !== "idle" || l.pending.size || l.t.subagents.size || l.turnPending || l.outbox.length) return;
    const due = l.reloadDue;
    l.reloadDue = undefined;
    await this.reload(l, session, due);
  }

  /** Each takes effect from the session's next turn. */
  private async reload(l: Live, session: CopilotSession, parts: Iterable<SetupPart>): Promise<void> {
    for (const part of parts) {
      try {
        if (part === "instructions") await session.rpc.instructions.reload();
        else if (part === "skills") await session.rpc.skills.reload();
        // The session's own customizations reload leaves hooks from explicit hook folders as they were.
        else await (await this.runtime()).rpc.sessions.reloadPluginHooks({ sessionId: session.sessionId });
      } catch (e: any) {
        console.error(`switchyard: couldn't reload ${part} in ${this.title(l)}: ${e.message}`);
      }
    }
  }

  setWake(id: string, wake: boolean): void {
    const l = this.need(id);
    this.store.updateSession(id, { wake });
    this.broadcast({ type: "session", session: this.summary(l) });
    this.wakeOrNotify(l);
  }

  private wakes(l: Live): boolean {
    return l.rec.wake ?? !!l.rec.automation;
  }

  /**
   * A background result is waiting for the next message. A session set to wake gets one from
   * Switchyard once it's idle, unless it waits on the user, was closed, or has had three wakes this
   * hour; otherwise the user is notified once.
   */
  private wakeOrNotify(l: Live): void {
    if (!l.resultWaiting || l.resultHandled) return;
    const session = l.session;
    const blocked = !session || !this.wakes(l) || !!l.rec.closedAt || l.pending.size > 0 || !wakeAllowed(l.wakes, Date.now());
    if (!blocked) {
      if (l.t.status !== "idle" || l.waking || l.turnPending || l.outbox.length) return;
      l.resultHandled = l.waking = true;
      l.wakes = [...l.wakes.filter((t) => Date.now() - t < 3_600_000), Date.now()];
      const text = wakeMessage(l.resultWaiting);
      console.log(`switchyard: waking ${this.title(l)}: ${text}`);
      // Marked as the system's, so it isn't counted as the user's message here or in events.jsonl.
      session.send({ prompt: text, mode: "enqueue", agentMode: l.mode ?? "autopilot", source: "system" } as any)
        .catch((e: any) => { l.waking = false; console.error(`switchyard: couldn't wake ${this.title(l)}: ${e.message}`); });
      return;
    }
    l.resultHandled = true;
    if (this.quiet(l)) { if (!this.worksForLead(l)) this.markUnread(l); }
    else this.alert(l, "result", `Finished after the turn ended: ${finishedWork(l.resultWaiting)}`);
  }

  /**
   * Asks the windows to notify. During quiet hours only a failure, or a question from a session the
   * user messaged a few minutes ago, gets through, without a sound; the rest wait for one summary
   * when quiet hours end.
   */
  private alert(l: Live, kind: string, text?: string): void {
    const quiet = this.quietHours();
    if (quiet && !breaksQuiet(kind, l.rec.userAt, Date.now())) {
      if (kind === "done") this.finishedQuietly.add(l.rec.id);
      return;
    }
    this.broadcast({ type: "attention", kind, ...this.summary(l), text, ...(quiet ? { silent: true } : {}) });
  }

  /**
   * Quiet hours are over: one notification for the sessions that need the user now, or that
   * finished meanwhile and haven't been sent anything since, rather than one for each.
   */
  quietHoursEnded(): void {
    const finished = this.finishedQuietly;
    this.finishedQuietly = new Set();
    const need = [...this.live.values()].filter((l) => !l.rec.closedAt
      && (this.asking(l).length > 0 || (!!l.resultWaiting && !this.quiet(l)) || finished.has(l.rec.id)));
    if (!need.length) return;
    const asked = this.questionsWaiting();
    const title = asked.length === need.length ? questionsTitle(asked.reduce((n, a) => n + a.n, 0)) : summaryTitle(need.length);
    this.broadcast({ type: "attention", kind: "summary", title, text: this.titleList(need) });
  }

  /**
   * Once a morning, when quiet hours end on a day they don't end on their own (a weekend), the
   * questions still open, so one asked late the night before isn't left to scroll away.
   */
  morningNotice(): void {
    const asked = this.questionsWaiting();
    if (!asked.length) return;
    this.broadcast({ type: "attention", kind: "summary", title: questionsTitle(asked.reduce((n, a) => n + a.n, 0)), text: this.titleList(asked.map((a) => a.l)), ...(this.quietHours() ? { silent: true } : {}) });
  }

  /** Open sessions with a question waiting on the user, and how many each has. */
  private questionsWaiting(): { l: Live; n: number }[] {
    return [...this.live.values()].filter((l) => !l.rec.closedAt && this.asking(l).length).map((l) => ({ l, n: this.asking(l).length }));
  }

  private titleList(ls: Live[]): string {
    const titles = ls.slice(0, 3).map((l) => this.title(l));
    return titles.join("\n") + (ls.length > titles.length ? `\nand ${ls.length - titles.length} more` : "");
  }

  /** Settings changed, so check-backs may start or stop. */
  keepAllWarm(): void {
    for (const l of this.live.values()) this.keepWarm(l);
  }

  private checkBackDue(l: Live): number | undefined {
    const work = l.shells.length + l.t.subagents.size;
    if (!work) l.waitSince = undefined;
    else if (l.t.status === "running" && l.t.mainDone) l.waitSince ??= Date.now();
    const blocked = !l.session || !!l.rec.closedAt || l.pending.size > 0 || !!l.resultWaiting || l.outbox.length > 0 || !!l.turnPending || !!l.checkingBack || !!l.waking;
    return checkBackAt({ on: this.store.settings().checkBack, model: l.t.model ?? l.rec.model, status: l.t.status, mainDone: l.t.mainDone, work, blocked, since: l.waitSince, lastTurn: l.turnEndedAt });
  }

  /**
   * While the agent's turn is over and its own attached shell commands or sub-agents still run, sends
   * it a check-back every few minutes, so a short-lived prompt cache doesn't lapse before the work
   * finishes. The wake takes over once it has.
   */
  private keepWarm(l: Live): void {
    const due = this.checkBackDue(l);
    if (due === l.checkBackDue && (due === undefined || l.checkBackTimer)) return;
    clearTimeout(l.checkBackTimer);
    l.checkBackTimer = undefined;
    l.checkBackDue = due;
    if (due !== undefined) l.checkBackTimer = setTimeout(() => this.checkBack(l), Math.max(0, due - Date.now()));
  }

  private checkBack(l: Live): void {
    l.checkBackTimer = undefined;
    const due = this.checkBackDue(l);
    const session = l.session;
    if (due === undefined || due > Date.now() + 1_000 || !session) return this.keepWarm(l);
    l.checkingBack = true;
    l.checkBackDue = undefined;
    const agents = runningAgents(l.t).map((a) => a.name);
    console.log(`switchyard: checking back on ${this.title(l)} to keep its prompt cache warm`);
    // Marked as the system's, so it isn't counted as the user's message here or in events.jsonl.
    // "enqueue" would wait for the background work to end, since the runtime counts the session as running until then.
    session.send({ prompt: checkBackMessage([...l.shells, ...agents]), mode: "immediate", agentMode: l.mode ?? "autopilot", source: "system" } as any)
      .catch((e: any) => { l.checkingBack = false; console.error(`switchyard: couldn't check back on ${this.title(l)}: ${e.message}`); this.keepWarm(l); });
  }

  /**
   * Sub-sessions and automation runs work in the background: finishing a turn, or a background
   * result arriving, only marks them unread. They still ask for the user, with a notification and
   * an amber light, for a question, form, plan or permission, and when they fail.
   */
  private quiet(l: Live): boolean {
    return !!l.rec.parentId || !!l.rec.automation || this.worksForLead(l);
  }

  /** A worker under a lead: its lead hears when it finishes and tells the user, so it marks nothing unread itself. */
  private worksForLead(l: Live): boolean {
    return !!this.leadAboveId(l.rec.id);
  }

  /** What the session waits on the user for: its open requests, less questions still held for its lead. */
  private asking(l: Live): Pending[] {
    return [...l.pending.values()].filter((p) => !p.heldFor);
  }

  private markUnread(l: Live): void {
    if (l.rec.unread) return;
    this.store.updateSession(l.rec.id, { unread: true });
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /** The user has looked at the session, so it's no longer unread. */
  seen(id: string): void {
    const l = this.need(id);
    const now = Date.now();
    const stale = !l.rec.viewedAt || now - Date.parse(l.rec.viewedAt) > VIEWED_EVERY_MS;
    if (!l.rec.unread && !stale) return;
    this.store.updateSession(id, { unread: undefined, viewedAt: new Date(now).toISOString() });
    this.broadcast({ type: "session", session: this.summary(l) });
  }

  /** Unknown counts as yes, since parking a session with schedules stops them. */
  private async hasSchedules(l: Live): Promise<boolean> {
    // A PR watcher runs in the runtime like a schedule, and parking would stop it.
    if (watching(l.rec.prWatch)) return true;
    return ((await this.refreshSchedules(l)) ?? 1) > 0;
  }

  /** Reads how many schedules a live session has and shows a change in its summary; undefined if it couldn't be read. */
  private async refreshSchedules(l: Live): Promise<number | undefined> {
    if (!l.session) return undefined;
    let entries: ScheduleEntry[];
    try { entries = (await l.session.rpc.schedule.list()).entries as ScheduleEntry[]; } catch { return undefined; }
    const shown = (list: ScheduleEntry[]) => JSON.stringify(list.map(scheduleView));
    if (entries.length !== l.schedules || shown(entries) !== shown(l.scheduleEntries)) {
      l.schedules = entries.length;
      l.scheduleEntries = entries;
      this.broadcast({ type: "session", session: this.summary(l) });
    }
    return entries.length;
  }

  private depth(rec: SessionRecord): number {
    let n = 0;
    for (let p = rec.parentId; p && n < 10; p = this.store.session(p)?.parentId) n++;
    return n;
  }

  private title(l: Live): string {
    const led = this.leadEffort(l.rec.id);
    if (led) return led.name;
    if (l.rec.display) return l.rec.display;
    if (l.rec.named && l.rec.title) return l.rec.title;
    return l.t.title ?? l.rec.title ?? l.t.firstPrompt ?? `session ${l.rec.id.slice(0, 8)}`;
  }

  /** A session's canvases: Switchyard serves its own, so they show whether or not the session is live; other providers' only work while it is. */
  private canvasList(l: Live): { instanceId: string; title: string; url?: string; closed?: boolean }[] {
    return Object.entries(l.t.canvases).flatMap(([instanceId, c]) => {
      const own = c.extensionId !== "switchyard" ? undefined
        : c.canvasId === "choices" && this.choices.has(l.rec.id, instanceId) ? Choices.url(l.rec.id, instanceId)
        : c.canvasId === "page" && this.pages.has(l.rec.id, instanceId) ? Pages.url(l.rec.id, instanceId) : undefined;
      if (own) return [{ instanceId, title: c.title, url: own, ...(c.closed ? { closed: true } : {}) }];
      return l.session && c.url && !c.closed ? [{ instanceId, title: c.title, url: c.url }] : [];
    });
  }

  /** The open canvases of the sessions whose questions `l`'s open questions pass on, each marked with the session it's from. */
  private relayedCanvases(l: Live): { instanceId: string; title: string; url?: string; from: string }[] {
    const from = new Set([...l.pending.values()].flatMap((q) => q.relays?.map((r) => r.sessionId) ?? []));
    return [...from].flatMap((id) => {
      const c = this.live.get(id);
      return c ? this.openCanvases(c).map((x) => ({ ...x, instanceId: `${id}/${x.instanceId}`, from: id })) : [];
    });
  }

  /** Each open session's top-level conversation, by id. */
  private tops(): Map<string, string> {
    return topOf([...this.live.values()].map((l) => l.rec));
  }

  /** The top-level conversation a session belongs to; a closed one still belongs to its creator's. */
  private topId(rec: SessionRecord): string | undefined {
    const tops = this.tops();
    return tops.get(rec.id) ?? tops.get(creatorId(rec) ?? "");
  }

  /** A session whose only questions are held for its lead isn't waiting on the user yet. */
  private shownStatus(l: Live): Status {
    return l.t.status === "waiting" && l.pending.size && !this.asking(l).length ? "running" : l.t.status;
  }

  /** A session as part of its conversation. */
  private part(l: Live): Part {
    const asking = this.asking(l).length;
    return {
      status: this.shownStatus(l),
      intent: l.t.intent, subagents: l.t.subagents.size, shells: l.shells, background: l.detached,
      watches: [...this.watches.of(l.rec.id), ...(watching(l.rec.prWatch) || (l.rec.prWatch?.state === "complete" && l.rec.prWatch.pulse) ? [{ name: `PR ${l.rec.prWatch!.url.split("/").pop()}`, status: l.rec.prWatch!.state === "complete" ? "PR green, waiting to merge" : undefined }] : [])], schedules: l.session ? l.scheduleEntries.map((e) => e.nextRunAt) : [],
      cloud: !!l.rec.cloud?.some((c) => c.running), queued: !!this.resources.heldFor(l.rec.id), asks: asking, resultWaiting: l.resultWaiting && finishedWork(l.resultWaiting),
      goal: this.leadEffort(l.rec.id)?.goal?.status === "active" || undefined,
    };
  }

  /** The state of the conversation `l` heads, or nothing when it isn't a top-level one. */
  private conversationOf(l: Live, tops: Map<string, string>) {
    if (tops.get(l.rec.id) !== l.rec.id) return undefined;
    const helpers = [...tops].flatMap(([id, top]) => (top === l.rec.id && id !== top && this.live.get(id)) || []);
    const goal = this.leadEffort(l.rec.id)?.goal;
    const steps = goal?.status === "active" ? { done: goal.steps?.filter((s) => s.done).length ?? 0, total: goal.steps?.length ?? 0, goal: true }
      : l.todos.open + l.todos.done ? { done: l.todos.done, total: l.todos.open + l.todos.done } : undefined;
    return conversation({
      ...this.part(l), prs: this.convPrs.get(l.rec.id) ?? [], unread: !!l.rec.unread,
      kept: l.rec.kept, viewedAt: l.rec.viewedAt, lastActiveAt: l.rec.lastActiveAt, steps,
    }, helpers.map((h) => this.part(h)));
  }

  private summary(l: Live, tops = this.tops()) {
    const waiting = waitingOn(l.t, l.shells);
    const asking = this.asking(l);
    const askingLead = l.pending.size - asking.length;
    return {
      id: l.rec.id,
      effortId: l.rec.effortId,
      parentId: l.rec.parentId,
      title: this.title(l),
      /** Its own topic, or its top conversation's for a helper. */
      topic: topicOf(l.rec.id, (x) => this.store.session(x)),
      /** The window its conversation was started in, which shows it when no window shows its topic. */
      startedIn: this.store.session(tops.get(l.rec.id) ?? l.rec.id)?.startedIn,
      /** New conversations that handed their first message here, each undone with POST /api/sessions/<from>/separate. */
      routed: l.rec.routed,
      status: this.shownStatus(l),
      /** The effort's lead, which the list shows first under the effort's name. */
      lead: !!this.leadEffort(l.rec.id) || undefined,
      /** The lead that took it on when it started; it reports there like a session the lead started. */
      adoptedBy: l.rec.adoptedBy,
      /** Questions waiting on its lead, which the user doesn't see as waiting on them. */
      askingLead: askingLead || undefined,
      intent: l.t.intent,
      subagentsRunning: l.t.subagents.size,
      /** The sub-agents still working, so the session list can show them under any session. */
      subagents: l.t.subagents.size ? runningAgents(l.t) : undefined,
      /** The main agent's turn is over, though the session still runs: no model turn is live. */
      turnOver: !!waiting,
      /** A model turn is under way, which "Thinking…" stands for; a session starting or between turns has none. */
      turnLive: turnLive(l),
      /** Background sub-agents are still working; the session's own turn is over. */
      waitingOnSubagents: !!waiting?.agents,
      /** Background shell commands still running, once the agent's turn is over. */
      waitingOnShells: waiting?.shells.length ? waiting.shells : undefined,
      /** Shell commands still running that report back to the session, whatever its status. */
      shellsRunning: l.shells.length || undefined,
      /** Detached shell commands still running, which don't keep the session running. */
      background: l.detached.length ? l.detached : undefined,
      /** What finished after the turn ended; its result reaches the agent with the next message. */
      resultWaiting: l.resultWaiting && finishedWork(l.resultWaiting),
      /** A sub-session or automation run, which notifies only when it needs the user or fails. */
      quiet: this.quiet(l),
      /** The session finished something the user hasn't opened it to see yet. */
      unread: !!l.rec.unread,
      /** The mode its turns run in, which decides whether tool use waits for the user. */
      mode: l.mode ?? (isMode(l.t.mode) ? l.t.mode : undefined),
      /** When the user last sent it a message or answered it. */
      userAt: l.rec.userAt,
      /** When the user last had it on screen, and the session that started it through the API. */
      viewedAt: l.rec.viewedAt,
      startedBy: l.rec.startedBy,
      /** Switchyard sends a message when background work finishes after the session stopped. */
      wake: this.wakes(l),
      todos: l.todos.open ? l.todos : undefined,
      pending: asking.length,
      /** What the session waits on the user for, for the tray of open questions across sessions. */
      questions: asking.length ? asking.map(questionView) : undefined,
      /** Copilot's PR watcher on the PR it's merging, for that PR's row on the effort home; a parked session's watcher isn't running. */
      prWatch: l.session ? l.rec.prWatch : undefined,
      /** Waiting for memory to start or resume, with memory when it was held. */
      queued: (() => { const h = this.resources.heldFor(l.rec.id); return h && queuedView(h); })(),
      watches: (() => { const ws = this.watches.of(l.rec.id); return ws.length ? ws.map(watchView) : undefined; })(),
      /** Its scheduled prompts, which don't run while a question is open. */
      held: l.pending.size && l.scheduleEntries.length ? heldSchedules(l.scheduleEntries) : undefined,
      live: !!l.session,
      /** /every and /after prompts the session has; they run only while it's live. */
      schedules: l.schedules,
      /** The same prompts, listed in the header with the watches so the two read as one set of checks. */
      prompts: l.scheduleEntries.length ? l.scheduleEntries.map(scheduleView) : undefined,
      /** Copilot cloud tasks its tools started; `running` while the command waiting on one runs here. */
      cloud: l.rec.cloud?.length ? l.rec.cloud.map(({ url, startedAt, running }) => ({ url, startedAt, running })) : undefined,
      /** Runs in a Copilot cloud sandbox on this repository; `ended` once closing deleted the sandbox. */
      remote: l.rec.remote ? { repo: l.rec.remote.repo, url: l.rec.remote.taskUrl, ...(l.rec.remote.endedAt ? { ended: true } : {}) } : undefined,
      // What the session reports it runs on, falling back to what was asked for before its first turn.
      ...(l.t.model ? { model: l.t.model, effort: l.t.effort, context: l.t.context } : { model: l.rec.model, effort: l.rec.effort, context: l.rec.context }),
      outbox: l.outbox,
      /** PID of a terminal copilot that has this session open, if any. */
      elsewhere: this.scanner.elsewhere.get(l.rec.id),
      // Switchyard serves its own canvases, so they show whether or not the session is live; other
      // providers' canvases only work while the session is.
      // Then the open canvases of sessions whose questions this one's question passes on, so they show beside it.
      canvases: [...this.canvasList(l), ...this.relayedCanvases(l)],
      /** How many PRs, issues, docs, boards and files it and its helpers made; GET /api/sessions/<id>/made lists them. */
      made: this.madeCounts.get(l.rec.id) || undefined,
      needsAuth: Object.entries(l.t.mcp).filter(([, s]) => s === "needs-auth").map(([n]) => n),
      /** For a top-level conversation: its status line and where it is in its lifecycle (see conversation.ts). */
      conversation: this.conversationOf(l, tops),
      createdAt: l.rec.createdAt,
      lastActiveAt: l.rec.lastActiveAt,
      closedAt: l.rec.closedAt,
    };
  }
}

/** The model, effort and context tier a session last ran with, read from its history. */
async function lastModel(file: string): Promise<Choice | undefined> {
  if (!existsSync(file)) return undefined;
  let found: Choice | undefined;
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    // Only a few lines matter, and histories can run to tens of megabytes, so skip the rest unparsed.
    if (!line.includes('"session.start"') && !line.includes('"session.resume"') && !line.includes('"session.model_change"')) continue;
    try {
      const d = JSON.parse(line).data ?? {};
      const model = d.newModel ?? d.selectedModel;
      if (model) found = { model, effort: d.reasoningEffort || undefined, context: d.contextTier || undefined };
    } catch {}
  }
  return found;
}


class Cancelled extends Error {
  constructor() { super("not sent: the session was stopped or closed before it resumed"); }
}

/** The pictures sent with an answer that fit what the question offered; any others are left out. */
export function answerImages(offer: Pending["images"], sent: unknown): { attachments?: { type: "image"; data: string; mimeType: string; displayName?: string }[] } {
  if (!offer || !Array.isArray(sent)) return {};
  const fit = sent
    .filter((i) => typeof i?.data === "string" && offer.allowedMimeTypes.includes(i.mimeType) && Buffer.byteLength(i.data, "base64") <= offer.maxBytesPerImage)
    .slice(0, offer.maxCount)
    .map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType, ...(typeof i.name === "string" ? { displayName: i.name } : {}) }));
  return fit.length ? { attachments: fit } : {};
}

/** A pending request as the tray lists it: enough to recognize it, not to answer it. */
/** Tells a session that one it's waiting on has been held for memory a long time. */
export function longWaitNote(title: string, id: string, r: { level: number; availablePct: number }): string {
  return `(Switchyard: "${title}" (${id}) is still queued for memory, and starts by itself once there's room. Memory now: pressure level ${r.level}, ${r.availablePct}% available. Nothing to do unless it's urgent; then say so to the user, since closing other sessions or apps frees memory.)`;
}

function questionView(p: Pending) {
  const text = (p.question ?? "").trim().split("\n").find((line) => line.trim()) ?? "";
  return { requestId: p.requestId, kind: p.kind, text: text.length > 240 ? `${text.slice(0, 239)}…` : text, ts: p.ts, choices: p.choices, fallback: p.fallback && { answer: p.fallback.answer, deadline: new Date(p.fallback.deadline).toISOString() } };
}

function view(p: Omit<Pending, "resolve"> & { resolve?: unknown }) {
  const { resolve: _drop, fallbackTimer: _timer, holdTimer: _hold, said: _said, ...rest } = p;
  return rest;
}

// ask_user's answer has no way to say "cancelled": a blank answer reads to the agent as the user
// replying with nothing, so an unanswered question fails instead. On shutdown the runtime usually
// stops before either lands, and a resumed session sees the call as interrupted.
const UNANSWERED = Symbol("unanswered");
const UNANSWERED_TEXT = "Switchyard closed this question before the user answered, so there is no answer. Ask again if you still need one.";

function cancelled(p: { kind: Pending["kind"] }) {
  return p.kind === "ask" ? UNANSWERED : p.kind === "form" ? { action: "cancel" } : p.kind === "permission" ? { choice: "deny" } : { approved: false };
}

const isMode = (m: unknown): m is AgentMode => m === "interactive" || m === "plan" || m === "autopilot";

/** PID of another live Copilot process holding this session, if any. */
/**
 * The PID of a Copilot process other than Switchyard's that has a session open. The runtimes under
 * `oldHosts` count as other too, and the host's PID is what comes back for one of those.
 */
async function openElsewhere(id: string, oldHosts: number[] = []): Promise<number | undefined> {
  const dir = join(SESSION_STATE_DIR, id);
  if (!existsSync(dir)) return;
  const table = await processTable();
  const hostOf = new Map(oldHosts.flatMap((host) => [host, ...descendants(table, host)].map((pid) => [pid, host] as const)));
  const mine = new Set(ownTree(table).filter((pid) => !hostOf.has(pid)));
  for (const f of readdirSync(dir)) {
    const m = f.match(/^inuse\.(\d+)\.lock$/);
    const pid = Number(m?.[1]);
    if (!m || !alive(pid)) continue;
    if (hostOf.has(pid)) return hostOf.get(pid);
    if (!mine.has(pid)) return pid;
  }
}

/** Whether a runtime process holds a session open, by the lock file it keeps in the session's folder. */
function heldBy(runtimePid: number | undefined): (id: string) => boolean {
  return (id) => !!runtimePid && alive(runtimePid) && existsSync(join(SESSION_STATE_DIR, id, `inuse.${runtimePid}.lock`));
}

/** The SDK protocol version the CLI installed as `version` speaks, read from its bundled SDK. */
function sdkProtocol(version: string): number | undefined {
  try {
    const m = /SDK_PROTOCOL_VERSION = (\d+)/.exec(readFileSync(join(CLI_PKG, version, "copilot-sdk/index.js"), "utf8"));
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

export type { Item };

const eventsFile = (id: string) => join(SESSION_STATE_DIR, id, "events.jsonl");
/** Where a session's history is: the runtime's log, or for a cloud session, the one Switchyard keeps. */
const historyFile = (rec: SessionRecord) => (rec.remote ? remoteHistory(rec.id) : eventsFile(rec.id));

/** The parts of the runtime's PR watcher status Switchyard keeps. */
function prWatchFields(r: any): Partial<PrWatch> {
  if (!r?.state) return {};
  return { state: String(r.state), blockedReason: r.blockedReason || undefined, summary: r.summary || undefined, headSha: r.headSha || undefined };
}
