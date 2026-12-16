// Add-ons from folders: landing spots above the list that live outside Switchyard, the way
// automations and notices do. Each folder in ADDONS_DIR is one add-on:
//
//   addon.json   {"name": "…", "icon": "🧹", "description": "…", "count": true}  (all optional)
//   index.html   a page of its own (an "app"), shown walled off from Switchyard with the helper
//                in src/ui/addon-client.js, which saves its state and runs its script
//   addon        an executable, with these commands:
//                  addon items             a JSON array of notices with items (notices.ts), shown
//                                          as Switchyard's own page of items when there's no index.html
//                  addon act <action> [<item>]   a button on that page
//                  addon run <action>      for the app: JSON from switchyard.run() on stdin, JSON back on stdout
//                  addon count             a whole number for its badge, when addon.json says "count": true
//
// Each add-on keeps a JSON object of state that its page, its script and anything else (a job
// writing the file, say) can read and change; $SWITCHYARD_ADDON_STATE names the file. Its badge is
// `addon count`, else the state's "count", else the number of items.
//
// An add-on can be turned off on this Mac (`.disabled.json` beside the state files, never its
// folder, which may be synced from a setup repo): it stays on the bar, greyed, and none of its scripts run until
// it's turned on again. Its state is left as it is.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { offers, parseNotices, sourceName, type Notice } from "./notices.ts";
import { ADDONS_DIR, PORT, STATE_DIR } from "./paths.ts";

const exec = promisify(execFile);
const SCAN_MS = 30_000;
const ITEMS_MS = 15 * 60_000;
const COUNT_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 30_000;
const ACT_TIMEOUT_MS = 10 * 60_000;
const MAX_STATE = 5 << 20;
const ID = /^[\w.:-]{1,200}$/;

export interface FolderAddOn {
  id: string;
  kind: "app" | "items";
  name: string;
  icon?: string;
  description?: string;
  count?: number;
  /** When its state last changed, so a window can mark one that changed since it looked. */
  rev?: number;
  /** What's wrong with it, such as addon.json that isn't JSON. */
  error?: string;
  /** Turned off on this Mac: greyed on the bar, and its scripts don't run. */
  disabled?: boolean;
}

interface Folder { id: string; dir: string; kind: "app" | "items"; name: string; icon?: string; description?: string; countCommand: boolean; script?: string; error?: string }

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** One add-on folder as Switchyard sees it, or nothing when the folder is neither an app nor has a script. */
export function readFolder(dir: string, folderName: string): Folder | undefined {
  const id = sourceName(folderName).replace(/[^\w.-]/g, "_");
  const script = executable(join(dir, "addon")) ? join(dir, "addon") : undefined;
  const app = existsSync(join(dir, "index.html"));
  if (!app && !script) return undefined;
  let meta: any = {};
  let error: string | undefined;
  if (existsSync(join(dir, "addon.json"))) {
    try { meta = JSON.parse(readFileSync(join(dir, "addon.json"), "utf8")) ?? {}; } catch (e) { error = `addon.json isn't JSON: ${(e as Error).message}`; }
  }
  const icon = text(meta.icon, 8);
  return {
    id, dir, kind: app ? "app" : "items", script, countCommand: meta.count === true,
    name: text(meta.name, 60) ?? id,
    ...(icon && [...new Intl.Segmenter().segment(icon)].length <= 2 ? { icon } : {}),
    ...(text(meta.description, 300) ? { description: text(meta.description, 300) } : {}),
    ...(error ? { error } : {}),
  };
}

function executable(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}

/** The state after a change: each key in the patch replaces the old one, and null removes it. */
export function mergeState(state: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = { ...state };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** A whole number from a count command's output, or nothing. */
export function parseCount(stdout: string): number | undefined {
  const n = Number(stdout.trim());
  return stdout.trim() && Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** A file inside one of the add-on's folders, never outside it through `..` or a link. */
export function insideFile(root: string, path: string): string | undefined {
  if (!path || path.split("/").some((p) => p === ".." || p.startsWith("."))) return undefined;
  try {
    const base = realpathSync(root);
    const full = realpathSync(join(base, path));
    const rel = relative(base, full);
    return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && statSync(full).isFile() ? full : undefined;
  } catch { return undefined; }
}

export class AddOnFolders {
  private folders = new Map<string, Folder>();
  private items = new Map<string, Notice[]>();
  private counts = new Map<string, number | undefined>();
  private revs = new Map<string, number>();
  private off = new Set<string>();
  private timers: NodeJS.Timeout[] = [];
  private shown = "";
  // One script run at a time per add-on, so it never races itself over its own state.
  private busy = new Map<string, Promise<unknown>>();
  private readonly onChange: (list: FolderAddOn[]) => void;
  private readonly dir: string;
  private readonly stateDir: string;

  constructor(onChange: (list: FolderAddOn[]) => void, dir = ADDONS_DIR, stateDir = join(STATE_DIR, "addons")) {
    this.onChange = onChange;
    this.dir = dir;
    this.stateDir = stateDir;
  }

  start(): void {
    this.off = this.readOff();
    this.scan();
    void this.refreshAll();
    this.timers.push(setInterval(() => this.scan(), SCAN_MS));
    this.timers.push(setInterval(() => void this.refreshAll(true), COUNT_MS));
    this.timers.push(setInterval(() => void this.refreshAll(), ITEMS_MS));
  }

  stop(): void { for (const t of this.timers) clearInterval(t); }

  ids(): string[] { return [...this.folders.keys()]; }

  view(): FolderAddOn[] {
    return [...this.folders.values()].map((f) => {
      if (this.off.has(f.id)) {
        return { id: f.id, kind: f.kind, name: f.name, disabled: true, ...(f.icon ? { icon: f.icon } : {}), ...(f.description ? { description: f.description } : {}), ...(f.error ? { error: f.error } : {}) };
      }
      const state = this.state(f.id);
      const items = this.items.get(f.id)?.reduce((n, x) => n + (x.items?.length ?? 0), 0);
      const count = this.counts.get(f.id) ?? (typeof state.count === "number" ? state.count : undefined) ?? (f.kind === "items" ? items : undefined);
      return {
        id: f.id, kind: f.kind, name: f.name,
        ...(f.icon ? { icon: f.icon } : {}), ...(f.description ? { description: f.description } : {}),
        ...(count ? { count } : {}), ...(this.revs.get(f.id) ? { rev: this.revs.get(f.id) } : {}), ...(f.error ? { error: f.error } : {}),
      };
    });
  }

  folder(id: string): Folder | undefined { return this.folders.get(id); }

  disabled(id: string): boolean { return this.off.has(id); }

  private offFile(): string { return join(this.stateDir, ".disabled.json"); }

  private readOff(): Set<string> {
    try {
      const ids = JSON.parse(readFileSync(this.offFile(), "utf8"));
      return new Set(Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : []);
    } catch { return new Set(); }
  }

  /** Turns an add-on off or on for this Mac. Turning it on reads its items and count straight away. */
  setDisabled(id: string, disabled: boolean): void {
    if (!this.folders.has(id)) throw Object.assign(new Error("no such add-on"), { status: 404 });
    if (disabled === this.off.has(id)) return;
    if (disabled) this.off.add(id);
    else this.off.delete(id);
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = `${this.offFile()}.tmp`;
    writeFileSync(tmp, JSON.stringify([...this.off].sort()));
    renameSync(tmp, this.offFile());
    if (disabled) { this.items.delete(id); this.counts.delete(id); }
    this.changed();
    if (!disabled) void this.refresh(id);
  }

  private on(id: string): void {
    if (this.off.has(id)) throw Object.assign(new Error("This add-on is turned off on this Mac"), { status: 409 });
  }

  /** Reads the folder again: new add-ons appear, removed ones go, and state a job wrote shows. */
  scan(): void {
    const next = new Map<string, Folder>();
    let names: string[] = [];
    try { names = readdirSync(this.dir).sort(); } catch {}
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const dir = join(this.dir, name);
      try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
      const f = readFolder(dir, name);
      if (f && !next.has(f.id)) next.set(f.id, f);
    }
    const added = [...next.keys()].filter((id) => !this.folders.has(id));
    this.folders = next;
    for (const id of next.keys()) this.revs.set(id, this.stateRev(id));
    for (const id of added) void this.refresh(id);
    this.changed();
  }

  private changed(): void {
    const view = this.view();
    const text = JSON.stringify(view);
    if (text === this.shown) return;
    this.shown = text;
    this.onChange(view);
  }

  private stateFile(id: string): string { return join(this.stateDir, `${id}.json`); }
  filesDir(id: string): string {
    const dir = join(this.stateDir, "files", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private stateRev(id: string): number {
    try { return Math.floor(statSync(this.stateFile(id)).mtimeMs); } catch { return 0; }
  }

  state(id: string): Record<string, unknown> {
    try {
      const s = JSON.parse(readFileSync(this.stateFile(id), "utf8"));
      return s && typeof s === "object" && !Array.isArray(s) ? s : {};
    } catch { return {}; }
  }

  /** Changes an add-on's state and says so to every window. */
  patchState(id: string, patch: Record<string, unknown>): { state: Record<string, unknown>; rev: number } {
    const next = mergeState(this.state(id), patch);
    const body = JSON.stringify(next);
    if (body.length > MAX_STATE) throw Object.assign(new Error("An add-on's state is at most 5 MB"), { status: 413 });
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = `${this.stateFile(id)}.tmp`;
    writeFileSync(tmp, body);
    renameSync(tmp, this.stateFile(id));
    const rev = Math.max(this.stateRev(id), (this.revs.get(id) ?? 0) + 1);
    this.revs.set(id, rev);
    this.changed();
    return { state: next, rev };
  }

  itemsOf(id: string): Notice[] { return this.items.get(id) ?? []; }

  private env(f: Folder) {
    return { ...process.env, SWITCHYARD_ADDON_STATE: this.stateFile(f.id), SWITCHYARD_ADDON_FILES: this.filesDir(f.id), SWITCHYARD_URL: `http://127.0.0.1:${PORT}` };
  }

  private queue<T>(id: string, work: () => Promise<T>): Promise<T> {
    const done = (this.busy.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.busy.set(id, done);
    void done.finally(() => { if (this.busy.get(id) === done) this.busy.delete(id); }).catch(() => {});
    return done;
  }

  private async script(f: Folder, args: string[], timeout: number, input?: string): Promise<string> {
    const child = exec(f.script!, args, { cwd: f.dir, timeout, maxBuffer: 1 << 24, env: this.env(f) });
    if (input !== undefined) { child.child.stdin?.end(input); }
    try { return (await child).stdout; } catch (e: any) {
      throw new Error(e?.killed ? `addon ${args[0]} took too long` : String(e?.stderr ?? "").trim().split("\n").at(-1) || `addon ${args[0]} failed${e?.code != null ? ` (exit ${e.code})` : ""}`);
    }
  }

  /** Runs `addon items` and `addon count` as the add-on asks for them; `countOnly` skips items. */
  refresh(id: string, countOnly = false): Promise<void> {
    const f = this.folders.get(id);
    if (!f?.script || this.off.has(id)) return Promise.resolve();
    return this.queue(id, async () => {
      if (f.kind === "items" && !countOnly) {
        const out = await this.script(f, ["items"], READ_TIMEOUT_MS).catch((e) => JSON.stringify([{ severity: "warning", title: `The ${f.name} add-on couldn't list its items`, detail: e.message }]));
        this.items.set(id, parseNotices(id, out));
      }
      if (f.countCommand) this.counts.set(id, parseCount(await this.script(f, ["count"], READ_TIMEOUT_MS).catch(() => "")));
      else this.counts.delete(id); // its addon.json dropped "count" since the last read
      this.revs.set(id, Math.max(this.revs.get(id) ?? 0, this.stateRev(id)));
      this.changed();
    });
  }

  private async refreshAll(countOnly = false): Promise<void> {
    await Promise.all(this.ids().map((id) => this.refresh(id, countOnly)));
  }

  /** A button on an items add-on's page: `addon act <action> [<item>…]`, only for buttons its page offers. Its items are read again afterwards. */
  async act(id: string, action: string, item?: string | string[]): Promise<{ message?: string }> {
    const f = this.folders.get(id);
    if (!f?.script || f.kind !== "items") throw Object.assign(new Error("No such add-on with items"), { status: 404 });
    this.on(id);
    if (!offers(this.itemsOf(id), action, item)) throw Object.assign(new Error("That button isn't on the page any more"), { status: 409 });
    const out = await this.queue(id, () => this.script(f, ["act", action, ...[item ?? []].flat()], ACT_TIMEOUT_MS)).finally(() => this.refresh(id));
    try { const m = JSON.parse(out)?.message; return typeof m === "string" ? { message: m } : {}; } catch { return {}; }
  }

  /** What an app's switchyard.run(action, data) asks of its script: `addon run <action>`, the data as JSON on stdin, JSON back. */
  async run(id: string, action: string, data: unknown): Promise<unknown> {
    const f = this.folders.get(id);
    if (!f?.script) throw Object.assign(new Error("This add-on has no addon script to run"), { status: 404 });
    this.on(id);
    if (!ID.test(action)) throw Object.assign(new Error("An action is letters, digits and . _ : -"), { status: 400 });
    const out = await this.queue(id, () => this.script(f, ["run", action], ACT_TIMEOUT_MS, JSON.stringify(data ?? null)));
    void this.refresh(id, true);
    this.revs.set(id, Math.max(this.revs.get(id) ?? 0, this.stateRev(id)));
    this.changed();
    try { return out.trim() ? JSON.parse(out) : null; } catch { return out; }
  }
}
