// Notices when Switchyard's own code or the Copilot CLI changes on disk, so the broker (or the
// runtime) can restart itself and open windows can reload, instead of someone having to do any of
// that by hand. Also pulls pushed commits into this clone every hour, so they reach the disk
// without anyone pulling by hand.
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, watch } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { CLI_PKG, HOST_DIR, ROOT, THEMES_DIR } from "./paths.ts";

const run = promisify(execFile);

const UI_DIR = join(ROOT, "src/ui");
const BROKER_DIR = join(ROOT, "src/broker");
// Your own themes count as UI, so open windows pick up a change to them.
const UI_DIRS = [UI_DIR, THEMES_DIR];

/** A fingerprint of the files directly in a folder; it changes when any of them does. */
export function fingerprint(dir: string): string {
  const h = createHash("sha1");
  for (const name of readdirSync(dir).sort()) {
    try { h.update(name).update(readFileSync(join(dir, name))); } catch {}
  }
  return h.digest("hex").slice(0, 12);
}

/**
 * Like fingerprint, but for the UI: every file under each folder, subfolders included, and folders
 * that don't exist count as empty.
 */
export function uiFingerprint(dirs: string[]): string {
  const h = createHash("sha1");
  const add = (dir: string, prefix: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) add(join(dir, e.name), `${prefix}${e.name}/`);
      else try { h.update(prefix + e.name).update(readFileSync(join(dir, e.name))); } catch {}
    }
  };
  dirs.forEach((dir, i) => add(dir, `${i}:`));
  return h.digest("hex").slice(0, 12);
}

/** The short sha of the commit checked out in a clone, or undefined if it isn't one. */
export function headCommit(root: string): string | undefined {
  try { return execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim(); } catch { return undefined; }
}

/** The newest installed CLI version, which `scripts/link-sdk.sh` links the SDK from at startup. */
export function newestCli(): string | undefined {
  if (!existsSync(CLI_PKG)) return undefined;
  return readdirSync(CLI_PKG).filter((v) => /^\d/.test(v)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
}

/** The newest installed CLI if it differs from `current` and is fully unpacked. */
export function newerCli(current: string | undefined): string | undefined {
  const newest = newestCli();
  return current && newest && newest !== current && existsSync(join(CLI_PKG, newest, "copilot-sdk")) ? newest : undefined;
}

/**
 * Why a new runtime can't start beside the one in use for a handover, or undefined if it can. It
 * needs memory to spare for a second runtime, and the new CLI must speak the SDK protocol the old
 * runtime does, since the next broker drives both with the new CLI's SDK.
 */
export function handoverBlocker(memory: { ok: boolean; availablePct: number }, runtimeProtocol: number | undefined, newProtocol: number | undefined): string | undefined {
  if (!memory.ok) return `memory is tight (${memory.availablePct}% available)`;
  if (runtimeProtocol === undefined || newProtocol === undefined || runtimeProtocol !== newProtocol) return `the new CLI speaks SDK protocol ${newProtocol ?? "unknown"} and the runtime ${runtimeProtocol ?? "unknown"}`;
  return undefined;
}

/** The CLI version this broker's SDK was linked from. */
export function linkedCli(): string | undefined {
  try { return realpathSync(join(ROOT, "vendor/copilot-sdk")).split("/").at(-2); } catch { return undefined; }
}

export interface UpdateWatch { ui: () => string; close: () => void }

/**
 * Calls onUi with a new fingerprint when the UI files change, and onRestart with a reason when the
 * broker's code, the runtime host's code or the installed CLI differs from what this broker started
 * with. `runtime` says the runtime has to restart too, not just the broker. A pull or an install
 * writes many files, so each waits for a quiet second before looking, and a restart waits for this
 * broker's own hourly pull, when `shouldPull` allows one, to finish installing dependencies.
 */
export function watchForUpdates(onUi: (version: string) => void, onRestart: (reason: string, runtime: boolean) => void, shouldPull: () => boolean = () => true): UpdateWatch {
  let ui = uiFingerprint(UI_DIRS);
  const broker = fingerprint(BROKER_DIR);
  const host = fingerprint(HOST_DIR);
  const cli = linkedCli();
  const timers = new Map<string, NodeJS.Timeout>();
  const later = (key: string, fn: () => void) => {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(fn, 1000));
  };
  let pulling = false;
  const checkBroker = () => {
    if (pulling) return;
    if (fingerprint(HOST_DIR) !== host) onRestart("Switchyard runtime host update", true);
    if (fingerprint(BROKER_DIR) !== broker) onRestart("Switchyard update", false);
  };
  const pull = async () => {
    if (pulling) return;
    pulling = true;
    try {
      const result = shouldPull() ? await pullUpstream(ROOT) : "up to date";
      if (result !== "up to date") console.log(`switchyard: upstream ${result}`);
    } catch (e: any) {
      console.error(`switchyard: couldn't pull upstream: ${failure(e)}`);
    }
    // Separate from the pull, so dependencies a failed install left behind are caught up on the next run.
    // The restart a pull causes runs the new code, which may need them.
    try {
      if (await installDeps(ROOT)) console.log("switchyard: installed npm dependencies");
    } catch (e: any) {
      console.error(`switchyard: couldn't install npm dependencies: ${failure(e)}`);
    } finally {
      pulling = false;
      checkBroker();
    }
  };
  void pull();
  const pullTimer = setInterval(pull, 60 * 60_000);
  pullTimer.unref();

  const watchers = [
    ...UI_DIRS.filter((dir) => existsSync(dir)).map((dir) => watch(dir, { recursive: true }, () => later("ui", () => {
      const next = uiFingerprint(UI_DIRS);
      if (next !== ui) { ui = next; onUi(next); }
    }))),
    watch(BROKER_DIR, () => later("broker", checkBroker)),
    watch(HOST_DIR, () => later("broker", checkBroker)),
    ...(existsSync(CLI_PKG) ? [watch(CLI_PKG, () => later("cli", () => {
      const newer = newerCli(cli);
      if (newer) onRestart(`Copilot CLI ${newer}`, true);
    }))] : []),
  ];
  for (const w of watchers) w.on("error", () => {});
  return { ui: () => ui, close: () => { clearInterval(pullTimer); for (const w of watchers) w.close(); for (const t of timers.values()) clearTimeout(t); } };
}

/**
 * Fetches the clone's upstream and fast-forwards to it. Leaves the clone alone when it has
 * uncommitted changes to tracked files or commits of its own. Says what happened, for the log.
 */
export async function pullUpstream(root: string): Promise<string> {
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args], { timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

  try { await git("rev-parse", "--abbrev-ref", "@{u}"); } catch { return "skipped: the branch has no upstream"; }
  if (await git("status", "--porcelain", "--untracked-files=no")) return "skipped: uncommitted changes";
  await git("fetch", "--quiet");
  if (await git("rev-list", "--count", "@{u}..HEAD") !== "0") return "skipped: commits that aren't upstream";
  const behind = await git("rev-list", "--count", "HEAD..@{u}");
  if (behind === "0") return "up to date";
  await git("merge", "--ff-only", "--quiet", "@{u}");
  return `pulled ${behind} commit(s)`;
}

/** Runs `npm install` in the clone if package-lock.json changed since its last successful install. Says whether it did. */
export async function installDeps(root: string): Promise<boolean> {
  const { stdout } = await run(join(ROOT, "scripts/install-deps.sh"), [root], { timeout: 660_000 });
  return stdout.trim() === "installed";
}

/** The first lines of a failed command's error, without npm's warnings, which come first and say nothing about the failure. */
export function failure(e: any): string {
  const text = String(e?.stderr || e?.message || e).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("npm warn"));
  return text.slice(0, 2).join(" / ") || String(e?.message ?? e).split("\n")[0];
}

/** How long a question may wait in a runtime being retired before its session moves anyway and asks again. */
export const QUESTION_MOVE_MS = Number(process.env.SWITCHYARD_QUESTION_MOVE_MINUTES ?? 30) * 60_000;

/** What a session that had its questions cut off to move to the new runtime is told. */
export function reaskMessage(asks: { question: string; choices?: string[] }[], reason: "runtime" | "move" = "runtime"): string {
  const each = asks.map((a) => `${a.question}${a.choices?.length ? `\nChoices: ${a.choices.map((c) => `"${c}"`).join(", ")}` : ""}`);
  return `Switchyard moved this session ${reason === "move" ? "to another effort" : "to the updated Copilot runtime"}, which cut off ${asks.length > 1 ? "your questions" : "your question"} before the user answered. Ask ${asks.length > 1 ? "them" : "it"} again now with ask_user, word for word, with the same choices, and nothing else first:\n\n${each.join("\n\n")}`;
}
