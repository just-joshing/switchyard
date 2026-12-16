// Per-workspace rollup for Sketchybar: ~/.local/state/switchyard/status.json, a flat status.txt
// ("<workspace>|<waiting|failed|result|running>" per line, for Lua), then a `switchyard_update` trigger.
// A session counts on the workspace of the window that owns it (src/ui/links.ts owningWindow), where
// its notifications come from too. With no Switchyard window open, nothing shows.
import { execFile } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "./paths.ts";
import { present } from "./quiet-hours.ts";
import { owningWindow } from "../ui/links.ts";
import { workspacesById } from "./windows.ts";
import type { Store, WindowRecord } from "./store.ts";

type SessionState = { id?: string; effortId: string; topic?: string; startedIn?: string; status: string; subagentsRunning: number; pending: number; background?: string[]; resultWaiting?: string; quiet?: boolean; userAt?: string };
interface Snapshot { sessions: SessionState[]; quietHours?: boolean; openWindows?: string[] }
type Workspace = { running: number; waiting: number; failed: number; result: number; subagents: number; background: number };

/**
 * Counts each workspace's sessions by state; `where` gives a session's workspace. During quiet
 * hours nothing counts as waiting or as a result, except in a session the user is talking to.
 */
export function rollup(sessions: SessionState[], where: (s: SessionState) => string | undefined, quietHours = false, now = Date.now()): Record<string, Workspace> {
  const workspaces: Record<string, Workspace> = {};
  for (const s of sessions) {
    const ws = where(s);
    if (!ws) continue;
    const w = (workspaces[ws] ??= { running: 0, waiting: 0, failed: 0, result: 0, subagents: 0, background: 0 });
    const heard = !quietHours || present(s.userAt, now);
    // A background result waits for the user's next message, unless the session is a sub-session
    // or automation run, which only marks itself unread for it. Like the sidebar's tray, it ranks
    // below a failure.
    if ((s.status === "waiting" || s.pending) && heard) w.waiting++;
    else if (s.status === "failed") w.failed++;
    else if (s.resultWaiting && !s.quiet && heard) w.result++;
    else if (s.status === "running" || s.status === "starting") w.running++;
    w.subagents += s.subagentsRunning;
    w.background += s.background?.length ?? 0;
  }
  return workspaces;
}

/** The one dot a workspace gets in the bar: what it wants from the user first, then whether it's working. */
export const barState = (w: Workspace): string => w.waiting ? "waiting" : w.failed ? "failed" : w.result ? "result" : w.running ? "running" : "";

/** The workspace a session's dot goes on: that of the open window that owns it, if AeroSpace has placed it. */
export function dotWorkspace(open: string[], windows: WindowRecord[]): (s: SessionState) => string | undefined {
  return (s) => {
    const owner = owningWindow({ sessionId: s.id, effortId: s.effortId, topic: s.topic, startedIn: s.startedIn }, open, windows);
    return owner.open ? windows.find((w) => w.id === owner.window)?.workspace : undefined;
  };
}

export class StatusFile {
  private timer?: NodeJS.Timeout;
  private last = "";

  private readonly store: Store;
  private readonly snapshot: () => Snapshot | undefined;

  constructor(store: Store, snapshot: () => Snapshot | undefined) {
    this.store = store;
    this.snapshot = snapshot;
  }

  /** Writes within half a second. Changes that arrive meanwhile join that write rather than delay it. */
  update(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      // This runs outside any request, so a failure here would otherwise stop the broker.
      const failed = (e: Error) => console.error(`switchyard: couldn't write the status file: ${e.message}`);
      try {
        const snapshot = this.snapshot();
        // Windows moved with AeroSpace's keys report nothing, so their workspaces are read fresh.
        if (snapshot) execFile("aerospace", ["list-windows", "--all", "--format", "%{window-id}|%{workspace}"], (err, out) => {
          try {
            if (!err) this.store.followWindows(workspacesById(out));
            this.write(snapshot);
          } catch (e) { failed(e as Error); }
        });
      } catch (e) {
        failed(e as Error);
      }
    }, 500);
  }

  private write(snapshot: Snapshot): void {
    const workspaces = rollup(snapshot.sessions, dotWorkspace(snapshot.openWindows ?? [], this.store.windows()), snapshot.quietHours);
    const json = JSON.stringify({ workspaces }, null, 2);
    if (json === this.last) return;
    this.last = json;
    const lines = Object.entries(workspaces)
      .map(([ws, w]) => [ws, barState(w)])
      .filter(([, state]) => state)
      .map(([ws, state]) => `${ws}|${state}\n`).join("");
    for (const [name, body] of [["status.json", json], ["status.txt", lines]]) {
      const file = join(STATE_DIR, name);
      writeFileSync(`${file}.tmp`, body);
      renameSync(`${file}.tmp`, file);
    }
    execFile("sketchybar", ["--trigger", "switchyard_update"], () => {});
  }
}
