// Copilot sessions running outside switchyard, such as `copilot` in iTerm. Read-only: they're
// found by their lock file (session-state/<id>/inuse.<pid>.lock, held by a live copilot process),
// with name and folder from workspace.yaml and status from the end of events.jsonl. Once one
// closes it stays listed for a day so it can be moved into switchyard.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { SESSION_STATE_DIR } from "./paths.ts";
import { descendants, footprints, ownTree, processTable, type Proc } from "./resources.ts";
import type { Status } from "./transcript.ts";

export interface External {
  id: string;
  pid?: number;
  title: string;
  cwd: string;
  status: Status;
  live: boolean;
  /** Memory of the copilot process holding it, shared by every session in that process. */
  processMB?: number;
  sessionsInProcess?: number;
  /** Run with no terminal, like a scheduled `copilot -p` job, rather than open in a terminal window. */
  background?: boolean;
  lastActiveAt: string;
  closedAt?: string;
}

const KEEP_CLOSED_MS = 24 * 3600_000;

export class ExternalScanner {
  private seen = new Map<string, External>();

  /** Switchyard's own sessions that a terminal copilot currently holds, by session id. */
  elsewhere = new Map<string, number>();

  async scan(ownedIds: Set<string>): Promise<External[]> {
    const table = await processTable();
    const copilots = new Map(topLevelCopilots(table, new Set(ownTree(table))).map((p) => [p.pid, p]));
    const byPid = new Map(table.map((p) => [p.pid, p]));
    const treeMB = (pid: number) => Math.round([pid, ...descendants(table, pid)].reduce((n, x) => n + (byPid.get(x)?.rssKB ?? 0), 0) / 1024);

    const live = new Map<string, number>();
    this.elsewhere = new Map();
    for (const id of readdirSync(SESSION_STATE_DIR)) {
      let files: string[];
      try { files = readdirSync(join(SESSION_STATE_DIR, id)); } catch { continue; }
      for (const f of files) {
        const m = f.match(/^inuse\.(\d+)\.lock$/);
        if (m && copilots.has(Number(m[1]))) (ownedIds.has(id) ? this.elsewhere : live).set(id, Number(m[1]));
      }
    }

    const perPid = new Map<number, number>();
    for (const pid of live.values()) perPid.set(pid, (perPid.get(pid) ?? 0) + 1);
    // Footprint, as Activity Monitor and the memory meter count it; resident size if that failed.
    const trees = new Map([...perPid.keys()].map((pid) => [pid, [pid, ...descendants(table, pid)]]));
    const foot = await footprints([...trees.values()].flat());
    const mbByPid = new Map([...trees].map(([pid, tree]) => [pid, foot.size ? Math.round(tree.reduce((n, x) => n + (foot.get(x) ?? 0), 0) / 1024) : treeMB(pid)]));

    const now = Date.now();
    for (const [id, pid] of live) {
      const dir = join(SESSION_STATE_DIR, id);
      const ws = readWorkspace(join(dir, "workspace.yaml"));
      const events = join(dir, "events.jsonl");
      const prev = this.seen.get(id);
      this.seen.set(id, {
        id, pid, live: true,
        title: ws.name || prev?.title || `session ${id.slice(0, 8)}`,
        cwd: ws.cwd ?? "",
        status: existsSync(events) ? statusFromTail(events) : "idle",
        processMB: mbByPid.get(pid), sessionsInProcess: perPid.get(pid),
        background: (copilots.get(pid)?.tty ?? "??") === "??",
        lastActiveAt: existsSync(events) ? statSync(events).mtime.toISOString() : new Date().toISOString(),
      });
    }
    for (const [id, s] of this.seen) {
      if (ownedIds.has(id)) { this.seen.delete(id); continue; }
      if (live.has(id)) continue;
      if (s.live) Object.assign(s, { live: false, pid: undefined, status: "parked", processMB: undefined, sessionsInProcess: undefined, closedAt: new Date().toISOString() });
      else if (s.closedAt && now - Date.parse(s.closedAt) > KEEP_CLOSED_MS) this.seen.delete(id);
    }
    return [...this.seen.values()].sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  }

  get(id: string): External | undefined {
    return this.seen.get(id);
  }
}

/** Copilot processes outside Switchyard (`mine`) that no other copilot started. A `copilot -p`
 * that a session or its scripts run is a helper step of that session, not a job of its own, and
 * its memory already counts toward the session that started it. */
export function topLevelCopilots(table: Proc[], mine: Set<number>): Proc[] {
  const copilots = table.filter((p) => /(^|\/)copilot$/.test(p.comm.split(" ")[0]) && !mine.has(p.pid));
  const helpers = new Set(copilots.flatMap((p) => descendants(table, p.pid)));
  return copilots.filter((p) => !helpers.has(p.pid));
}

function readWorkspace(file: string): { name?: string; cwd?: string } {
  try {
    const text = readFileSync(file, "utf8");
    return { name: workspaceField(text, "name"), cwd: workspaceField(text, "cwd") };
  } catch {
    return {};
  }
}

/** One top-level value from workspace.yaml. A multi-line value (a `copilot -p` prompt saved as
 * `name: |-` and an indented block) gives its first non-empty line. */
export function workspaceField(text: string, key: string): string | undefined {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.startsWith(`${key}: `));
  if (i < 0) return undefined;
  const value = lines[i].slice(key.length + 2).trim();
  if (!/^[|>][-+]?$/.test(value)) return value.replace(/^['"]|['"]$/g, "");
  for (const line of lines.slice(i + 1)) {
    if (line.trim() === "") continue;
    return /^\s/.test(line) ? line.trim() : undefined;
  }
  return undefined;
}

/** Status from the last events in a session's log: waiting, running or idle. */
export function statusFromTail(file: string): Status {
  const lines = readTail(file, 64 * 1024).split("\n").filter(Boolean);
  const open = new Set<string>();
  for (const line of lines) {
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    const t: string = e.type;
    const rid = e.data?.requestId ?? e.data?.toolCallId ?? "";
    if (/^(user_input|elicitation|permission|exit_plan_mode)\.requested$/.test(t)) open.add(rid);
    if (/^(user_input|elicitation|permission|exit_plan_mode)\.completed$/.test(t)) open.delete(rid);
  }
  if (open.size) return "waiting";
  for (let i = lines.length - 1; i >= 0; i--) {
    let t: string;
    try { t = JSON.parse(lines[i]).type; } catch { continue; }
    if (t === "session.idle" || t === "assistant.idle" || t === "session.shutdown") return "idle";
    if (t === "session.error") return "failed";
    if (/^(user\.message|assistant\.(turn_start|message|message_delta|reasoning)|tool\.)/.test(t)) return "running";
  }
  return "idle";
}

function readTail(file: string, bytes: number): string {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  try {
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const text = buf.toString("utf8");
    return len < size ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}
