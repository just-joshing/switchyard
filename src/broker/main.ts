// switchyard CLI: serve | open [window | topic] | status | stop | install | migrate
import { AddOnFolders } from "./addons.ts";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { bridgeRestart, KeepAwake, userIdleMs, working } from "./awake.ts";
import { Automations, DEFAULT_EFFORT, linkedEffortIn, listFolder, runScript, searchGitHub } from "./automations.ts";
import { nameLinks } from "./github.ts";
import { Hub } from "./hub.ts";
import { migrate, reportFile, requestFile, runRequested } from "./migrate.ts";
import { MorningClock, present, QuietClock } from "./quiet-hours.ts";
import { servedPort, tailnet } from "./tailnet.ts";
import { Metrics } from "./metrics.ts";
import { NoticeBoard } from "./notices.ts";
import { ServerBoard } from "./servers.ts";
import { HOME, HOST_DIR, PORT, ROOT, STATE_DIR } from "./paths.ts";
import { alive, descendants, killTree, ownRoots, processTable, ResourceMonitor } from "./resources.ts";
import { Server } from "./server.ts";
import { serverPid, stopShells } from "./shells.ts";
import { Store } from "./store.ts";
import { attentionNotice, httpPost, keychainTopic, Push } from "./push.ts";
import { MAIN, namedWindow } from "../ui/links.ts";
import { StatusFile } from "./status.ts";
import { fingerprint, headCommit, newerCli, watchForUpdates } from "./updates.ts";

const run = promisify(execFile);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER_FILE = join(STATE_DIR, "broker.json");
const RESTART_EXIT = 75;
const LABEL = "com.just-joshing.switchyard";

const [cmd = "open", ...args] = process.argv.slice(2);

switch (cmd) {
  case "serve": await serve(); break;
  case "open": await open(args[0]); break;
  case "status": await status(); break;
  case "stop": await fetch(`${BASE}/api/shutdown`, { method: "POST" }).catch(() => console.log("not running")); break;
  case "restart": await restart({ now: args.includes("--now"), runtime: args.includes("--runtime") }); break;
  case "install": await install(); break;
  case "migrate": await migrateCommand({ dryRun: args.includes("--dry-run"), reverse: args.includes("--reverse") }); break;
  default:
    console.log("usage: switchyard [open [window | topic] | serve | status | stop | restart [--runtime] [--now] | install | migrate [--dry-run] [--reverse]]");
    process.exit(1);
}

async function serve(): Promise<void> {
  // Read before anything is awaited, so it's as close as it can be to the code this broker loaded.
  const commit = headCommit(ROOT);
  mkdirSync(STATE_DIR, { recursive: true });
  await reapPrevious();
  writeBrokerFile();
  runRequested(STATE_DIR);

  const store = new Store();
  const quietClock = new QuietClock(() => store.settings().quietHours);
  const morning = new MorningClock(() => store.settings().quietHours);
  const statusFile = new StatusFile(store, () => ({ sessions: hub.summaries(), quietHours: quietClock.quiet, openWindows: server?.openWindowNames() ?? [] }));
  const keepAwake = new KeepAwake(() => working(hub.summaries()), () => store.settings().keepAwake);
  let server: Server;
  const push = new Push({
    settings: () => store.settings().push,
    topic: keychainTopic,
    idleMs: userIdleMs,
    base: async () => {
      const [net, port] = await Promise.all([tailnet(), servedPort(PORT)]);
      return net && port ? `https://${net.host}${port === 443 ? "" : `:${port}`}` : undefined;
    },
    post: httpPost,
  });
  const broadcast = (msg: Record<string, unknown>) => {
    server?.broadcast(msg);
    if (msg.type === "attention") void push.send(attentionNotice(msg, store.effort(String(msg.effortId ?? ""))?.name));
    // Streamed rows arrive with every token and never change a session's status.
    if (msg.type !== "items") { statusFile.update(); keepAwake.update(); }
  };
  const resources = new ResourceMonitor((r) => broadcast({ type: "resources", resources: r }), 30, () => process.env.SWITCHYARD_MEMORY_GATE !== "off" && store.settings().memoryGate);
  const metrics = new Metrics();
  const hub = new Hub(store, resources, metrics, broadcast);
  hub.quietHours = () => quietClock.quiet;
  hub.watches.start();
  // While it's quiet the status file is rewritten at every check, so a session the user was talking
  // to loses its amber in Sketchybar once they've been away for a while.
  const checkQuiet = () => {
    const changed = quietClock.check();
    if (changed) broadcast({ type: "quiet-hours", quiet: quietClock.quiet });
    else if (quietClock.quiet) statusFile.update();
    // On a day quiet hours end, their summary covers the open questions; on others, the morning notice does.
    const isMorning = morning.check();
    if (changed && !quietClock.quiet) hub.quietHoursEnded();
    else if (isMorning) hub.morningNotice();
  };
  const quietTimer = setInterval(checkQuiet, 15_000);
  const notices = new NoticeBoard((n) => broadcast({ type: "notices", notices: n }));
  const addonFolders = new AddOnFolders(() => hub.broadcastAddons());
  hub.folders = addonFolders;
  const localServers = new ServerBoard((servers) => broadcast({ type: "servers", servers }));
  let shownAutomations = "";
  const automations: Automations = new Automations({
    start: async (a, effortId, prompt, name) => {
      const s = await hub.create(effortId, { prompt, agentMode: a.mode, model: a.model, effort: a.reasoning, name, automation: a.id });
      hub.rename(s.id, name);
      // PR titles are anyone's text, so only Switchyard's list shows them; the agent keeps the address.
      nameLinks(name).then((titled) => { if (titled !== name) hub.rename(s.id, titled, false); }, () => {});
      return s.id;
    },
    status: (id) => {
      const s = hub.summaryOf(id);
      return s && { ...s, idleSince: hub.idleSince(id) };
    },
    close: (id) => hub.close(id),
    touched: (id) => metrics.talkedTo(id) || hub.reopenedByHand(id),
    effort: (id) => {
      if (store.effort(id)) return id;
      if (id !== DEFAULT_EFFORT) return undefined;
      // The id stays "automations" (from this name) so later runs find it; the shown name says what's in it.
      const effort = store.updateEffort(store.createEffort("Automations").id, { name: "Automation runs" });
      broadcast({ type: "effort", effort });
      return effort.id;
    },
    linkedEffort: (url) => linkedEffortIn(store.efforts(), url),
    list: listFolder,
    search: searchGitHub,
    script: runScript,
    changed: () => {
      const view = automations.view();
      const text = JSON.stringify(view);
      if (text === shownAutomations) return;
      shownAutomations = text;
      broadcast({ type: "automations", automations: view });
    },
    now: () => new Date(),
  });

  let stopping = false;
  // Exiting non-zero makes the launcher (launcher/launcher.c) start a fresh broker. With
  // `keepRuntime` the runtime host carries on with every session for the next broker to attach to.
  const shutdown = async (code = 0, keepRuntime = false) => {
    if (stopping) return;
    stopping = true;
    console.log(`switchyard: stopping${keepRuntime ? "; the runtime keeps running" : " with the runtime"}`);
    resources.stop();
    notices.stop();
    addonFolders.stop();
    localServers.stop();
    automations.stop();
    const stillWorking = keepRuntime && keepAwake.holding;
    keepAwake.stop();
    clearInterval(quietTimer);
    await hub.stop(keepRuntime);
    const table = await processTable();
    // The host and the shell server were started from here, so they're in this tree until this
    // process exits. Shells outlive a restart; only stopping Switchyard ends them.
    const shellServer = serverPid();
    if (code === 0 && !keepRuntime) await stopShells();
    const host = new Set([...ownRoots, ...(shellServer ? [shellServer] : [])].flatMap((pid) => [pid, ...descendants(table, pid)]));
    for (const pid of descendants(table, process.pid)) if (!host.has(pid) && alive(pid)) await killTree(pid);
    if (stillWorking) bridgeRestart();
    store.flush();
    rmSync(BROKER_FILE, { force: true });
    if (code === RESTART_EXIT && process.env.XPC_SERVICE_NAME !== LABEL) relaunch();
    process.exit(code);
  };
  // launchd stopping the broker, or logging out, leaves the sessions running; the host stops on its
  // own if no broker comes back.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => shutdown(0, true));

  // Restarting the broker leaves the runtime and its sessions running, so it only waits for work
  // that's on its way to the runtime. A new runtime is started beside the old one, which keeps its
  // busy sessions until each is idle (see Hub.handover). When it can't be, restarting the runtime
  // would cut off a working turn or an unanswered question, so that waits until no session is busy;
  // idle sessions resume from disk.
  let brokerTimer: NodeJS.Timeout | undefined;
  let restartTimer: NodeJS.Timeout | undefined;
  let pending: { reason: string; waitingFor: string[] } | undefined;
  let handoverTried = 0;
  const handOver = async (reason: string): Promise<boolean> => {
    handoverTried = Date.now();
    const why = await hub.handover();
    if (why) { console.log(`switchyard: can't start a new runtime beside the old one (${why})`); return false; }
    clearInterval(restartTimer);
    pending = undefined;
    restart({}, reason);
    return true;
  };
  const restart = (opts: { now?: boolean; runtime?: boolean }, reason = "restart requested"): string[] | Promise<string[]> => {
    if (opts.now) { setTimeout(() => shutdown(RESTART_EXIT), 100); return []; }
    if (opts.runtime && hub.handingOver) return [];
    if (opts.runtime && !restartTimer && !pending) return handOver(reason).then((done) => (done ? [] : queueRuntime(reason)));
    if (opts.runtime) return queueRuntime(reason);
    if (!opts.runtime) {
      const inFlight = hub.inFlight();
      console.log(`switchyard: restarting the broker (${reason})${inFlight.length ? ` once ${inFlight.length} session(s) settle` : ""}`);
      // Asked first, so new secret requests stop as soon as a restart is queued; the open ones expire within 5 minutes.
      brokerTimer ??= setInterval(() => {
        if (!server?.drainSecrets() && !hub.inFlight().length) { clearInterval(brokerTimer); shutdown(RESTART_EXIT, true); }
      }, 250);
      return inFlight;
    }
    return [];
  };
  const queueRuntime = (reason: string): string[] => {
    const busy = hub.busy();
    if (!server?.drainSecrets() && !busy.length) { setTimeout(() => shutdown(RESTART_EXIT), 100); return []; }
    if (!restartTimer) {
      console.log(`switchyard: runtime restart (${reason}) queued until ${busy.length} busy session(s) finish`);
      pending = { reason, waitingFor: busy };
      broadcast({ type: "restart", ...pending });
      // Two quiet readings in a row, so the gap between a run ending and a queued message
      // starting the next one doesn't count as idle.
      let quiet = 0;
      restartTimer = setInterval(() => {
        const left = hub.busy();
        pending = { reason, waitingFor: left };
        broadcast({ type: "restart", ...pending });
        quiet = server?.drainSecrets() || left.length ? 0 : quiet + 1;
        if (quiet >= 2) { clearInterval(restartTimer); shutdown(RESTART_EXIT); return; }
        // Memory may have freed up since, enough to start the new runtime beside this one after all.
        if (left.length && resources.current.ok && Date.now() - handoverTried > 60_000) void handOver(reason);
      }, 2000);
    }
    return busy;
  };

  // Code pulled into this clone restarts the broker straight away; a newly installed CLI or a change
  // to the runtime host hands over to a new runtime (see restart). Windows reload themselves when
  // the UI changes.
  const updates = watchForUpdates((ui) => broadcast({ type: "ui", version: ui }), (reason, runtime) => restart({ runtime }, reason));
  hub.onRuntimeStart = (host, adopted) => {
    console.log(`switchyard: ${adopted ? "attached again to" : "started"} runtime host ${host.pid} (runtime ${host.runtimePid}, Copilot CLI ${host.cli ?? "unknown"})`);
    if (!adopted) return;
    // A broker restarted for its own update can find the runtime older than what's installed.
    const newer = newerCli(host.cli);
    if (newer) restart({ runtime: true }, `Copilot CLI ${newer}`);
    else if (host.code && host.code !== fingerprint(HOST_DIR)) restart({ runtime: true }, "Switchyard runtime host update");
  };
  server = new Server(hub, store, resources, metrics, () => shutdown(), restart, () => ({ ui: updates.ui(), commit, restart: pending, oldRuntimes: hub.oldRuntimes(), notices: notices.current, servers: localServers.current, automations: automations.view(), awake: keepAwake.holding, quietHours: quietClock.quiet }));
  server.notices = notices;
  server.addonFolders = addonFolders;
  server.automations = automations;
  // Someone waits on a secret card, so it buzzes even in quiet hours when they've been talking to
  // that session, the way a question does; otherwise it arrives without a sound.
  server.onSecretRequests = (open) => push.secrets(open, (r) => !quietClock.quiet || present(r.sessionId ? store.session(r.sessionId)?.userAt : undefined, Date.now()));
  server.testPush = () => push.send({ title: "Switchyard push test: tap to open", body: "Sent from Switchyard's Settings", priority: 3 }, { force: true });
  server.onSettings = () => { keepAwake.check(); hub.keepAllWarm(); checkQuiet(); };
  await server.listen();
  resources.start();
  notices.start();
  addonFolders.start();
  localServers.start();
  await hub.start();
  automations.start();
  console.log(`switchyard: serving ${BASE} (broker ${process.pid}, commit ${commit ?? "unknown"})`);
}

/** Records this broker, so another can tell it's running. The runtime host keeps its own file (see host.ts). */
function writeBrokerFile(): void {
  const tmp = `${BROKER_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pid: process.pid }, null, 2));
  renameSync(tmp, BROKER_FILE);
}

/** When a process started, so a PID the system has since given to another process isn't mistaken for it. */
async function startedAt(pid: number): Promise<string> {
  const { stdout } = await run("ps", ["-o", "lstart=", "-p", String(pid)]).catch(() => ({ stdout: "" }));
  return stdout.trim();
}

/** The LaunchAgent's launcher brings a broker back after RESTART_EXIT; a broker started any other way starts its own successor. */
function relaunch(): void {
  const log = openSync(join(STATE_DIR, "serve.log"), "a");
  const wait = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done; exec "$0" serve`;
  spawn("/bin/sh", ["-c", wait, join(ROOT, "bin/switchyard")], { detached: true, stdio: ["ignore", log, log] }).unref();
}

async function restart(opts: { now: boolean; runtime: boolean }): Promise<void> {
  const res = await fetch(`${BASE}/api/restart`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(opts) }).catch(() => undefined);
  if (!res) return console.log("not running; `switchyard open` or launchd will start it");
  const { waitingFor } = await res.json() as { waitingFor: string[] };
  if (!opts.runtime || opts.now) return console.log(opts.now ? "restarting now, runtime included" : "restarting the broker; sessions keep running");
  if (!waitingFor.length) return console.log("restarting now, runtime included");
  console.log(`runtime restart queued: it happens when these finish (or run \`switchyard restart --now\`):\n${waitingFor.map((t) => `  - ${t}`).join("\n")}`);
}

/**
 * Refuse to run twice, and kill any runtime a broker from before the runtime host left behind. A
 * runtime host is left alone here: the broker attaches to it, or replaces it if it doesn't answer.
 */
async function reapPrevious(): Promise<void> {
  let prev: { pid?: number; runtimes?: { pid: number; started: string }[]; runtimePids?: number[] };
  try { prev = JSON.parse(readFileSync(BROKER_FILE, "utf8")); } catch { return; }
  if (prev.pid && prev.pid !== process.pid && alive(prev.pid) && (await isBroker(prev.pid))) {
    console.error(`switchyard: already running (pid ${prev.pid})`);
    process.exit(1);
  }
  const table = await processTable();
  for (const { pid, started } of Array.isArray(prev.runtimes) ? prev.runtimes : []) {
    const p = table.find((x) => x.pid === pid);
    if (p && /(^|\/)copilot$/.test(p.comm.split(" ")[0]) && started && (await startedAt(pid)) === started) {
      console.log(`switchyard: killing runtime ${pid} left by a previous broker`);
      await killTree(pid);
    }
  }
  // Older brokers recorded no start times. Their runtime, left orphaned, is an SDK runtime whose
  // parent is gone; anything else on that PID is someone else's.
  for (const pid of Array.isArray(prev.runtimePids) ? prev.runtimePids : []) {
    const p = table.find((x) => x.pid === pid);
    if (!p || p.ppid !== 1 || !/(^|\/)copilot$/.test(p.comm.split(" ")[0])) continue;
    const { stdout } = await run("ps", ["-o", "command=", "-p", String(pid)]).catch(() => ({ stdout: "" }));
    if (!/--headless\b.*--stdio\b/.test(stdout)) continue;
    console.log(`switchyard: killing orphaned runtime ${pid} left by a previous broker`);
    await killTree(pid);
  }
}

/** Moves state.json to topics, or back with `reverse` (see migrate.ts). A running broker restarts to run it. */
async function migrateCommand(opts: { dryRun: boolean; reverse: boolean }): Promise<void> {
  let pid: number | undefined;
  try { pid = JSON.parse(readFileSync(BROKER_FILE, "utf8")).pid; } catch {}
  if (opts.dryRun || !pid || !alive(pid) || !(await isBroker(pid))) return console.log(migrate(STATE_DIR, opts));
  rmSync(reportFile(STATE_DIR), { force: true });
  writeFileSync(requestFile(STATE_DIR), JSON.stringify({ reverse: opts.reverse }));
  const res = await fetch(`${BASE}/api/restart`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
  if (!res?.ok) {
    rmSync(requestFile(STATE_DIR), { force: true });
    return console.log(`switchyard is running (pid ${pid}) but didn't take the restart; nothing changed`);
  }
  const { waitingFor } = await res.json() as { waitingFor: string[] };
  console.log(`restarting the broker to migrate; sessions keep running${waitingFor.length ? `, once these settle: ${waitingFor.join(", ")}` : ""}`);
  for (const end = Date.now() + 15 * 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 1000))) {
    try { return console.log(readFileSync(reportFile(STATE_DIR), "utf8")); } catch {}
  }
  console.log(`still waiting for the broker to restart; it writes what it did to ${reportFile(STATE_DIR)}`);
}

async function isBroker(pid: number): Promise<boolean> {
  const { stdout } = await run("ps", ["-o", "command=", "-p", String(pid)]).catch(() => ({ stdout: "" }));
  return stdout.includes("broker/main.ts");
}

async function up(): Promise<boolean> {
  return fetch(`${BASE}/api/state`).then((r) => r.ok, () => false);
}

async function open(windowArg?: string): Promise<void> {
  if (!(await up())) {
    mkdirSync(STATE_DIR, { recursive: true });
    const log = openSync(join(STATE_DIR, "serve.log"), "a");
    spawn(join(ROOT, "bin/switchyard"), ["serve"], { detached: true, stdio: ["ignore", log, log] }).unref();
    for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500));
    if (!(await up())) throw new Error(`broker didn't start; see ${join(STATE_DIR, "serve.log")}`);
  }
  // The broker focuses the window if it's open and opens it if not.
  const window = windowArg ? namedWindow(windowArg) : MAIN;
  const r = await fetch(`${BASE}/api/windows/${encodeURIComponent(window)}/focus`, { method: "POST" });
  if (!r.ok) throw new Error(`couldn't open window ${window}: HTTP ${r.status}`);
  console.log(`${(await r.json()).opened ? "opened" : "focused"} window ${window}`);
}

async function status(): Promise<void> {
  if (!(await up())) return console.log("switchyard is not running");
  const s = await (await fetch(`${BASE}/api/state`)).json();
  const r = s.resources;
  console.log(`broker on commit ${s.commit ?? "unknown"}`);
  console.log(`memory: ${r.usedMB} of ${r.totalMB} MB in use, pressure level ${r.level}, ${r.availablePct}% available before compressing, switchyard ${r.ownMB} MB, other copilot ${r.other.count} (${r.other.mb} MB)${r.queued.length ? `, queued: ${r.queued.join("; ")}` : ""}`);
  for (const e of s.efforts) {
    const sessions = s.sessions.filter((x: any) => x.effortId === e.id);
    console.log(`${e.name}: ${sessions.length ? sessions.map((x: any) => `${x.status} ${x.title.slice(0, 40)}`).join(" | ") : "no sessions"}`);
  }
}

async function install(): Promise<void> {
  const label = LABEL;
  const plist = join(HOME, "Library/LaunchAgents", `${label}.plist`);
  const logDir = join(HOME, "Library/Logs/switchyard");
  mkdirSync(logDir, { recursive: true });
  const { stdout } = await run(join(ROOT, "scripts/build-launcher.sh"));
  const launcher = stdout.trim().split("\n").at(-1)!;
  writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${launcher}</string><string>${join(ROOT, "bin/switchyard")}</string><string>serve</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${process.env.PATH}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${join(logDir, "switchyard.log")}</string>
  <key>StandardErrorPath</key><string>${join(logDir, "switchyard.log")}</string>
</dict></plist>
`);
  const uid = process.getuid!();
  await run("launchctl", ["bootout", `gui/${uid}/${label}`]).catch(() => {});
  // bootout returns before the old job is gone, and bootstrap fails with error 5 until it is.
  for (let tries = 1; ; tries++) {
    try { await run("launchctl", ["bootstrap", `gui/${uid}`, plist]); break; } catch (e) {
      if (tries >= 20) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  console.log(`installed ${plist}; logs in ${logDir}`);
  console.log("Allow \"Switchyard Broker\" if macOS asks to find devices on your local network (System Settings > Privacy & Security > Local Network).");
  console.log(`Also add it under System Settings > Privacy & Security > Full Disk Access (+, Cmd+Shift+G, ${dirname(dirname(dirname(launcher)))}), or \`op\` in sessions reports "No accounts configured". A rebuilt launcher needs both allowed again.`);
  console.log("A runtime that was already running keeps no LAN access until it restarts: `switchyard restart --runtime`.");
}
