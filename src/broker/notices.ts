// Notices: news from outside Switchyard's sessions (a server problem, a failing job) shown in the
// sidebar instead of in any session's context. Each executable in NOTICES_DIR prints a JSON array:
//
//   [{ "severity": "error" | "warning" | "info", "title": "…", "detail": "optional", "url": "optional" }]
//
// An empty array means nothing to say. A script that fails or prints something else shows as a
// warning of its own, so a broken script can't pass for good news.
//
// A notice can also bring a page of items to triage, each with buttons ("items" and "actions"; the
// README's Setup has the format). A click runs the same script as `<script> act <action> [<item>]`,
// so the script, not a model, decides what each button does. Pictures on the page are files the
// script writes into the folder named by $SWITCHYARD_NOTICE_FILES.
import { execFile } from "node:child_process";
import { accessSync, constants, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { NOTICES_DIR, STATE_DIR } from "./paths.ts";

const run = promisify(execFile);
const EVERY_MS = 15 * 60_000;
const SCRIPT_TIMEOUT_MS = 30_000;
// An action can restore a whole album from a backup, say, which takes a while.
const ACTION_TIMEOUT_MS = 10 * 60_000;
export const NOTICE_FILES_DIR = join(STATE_DIR, "notice-files");
const PAGE_IMAGE = /\.(png|jpe?g|gif|webp)$/i;

export interface NoticeAction {
  id: string;
  label: string;
  tone?: "primary" | "danger";
  /** Asked before running it; the click runs only on OK. */
  confirm?: string;
  /** The button's label while it runs, like "Saving" for "Expected". */
  busy?: string;
  /** On the page: runs the items' button with the same id on every item ticked, in one `act`. */
  selected?: boolean;
}

/** One side of a row: text, or a picture from the source's files folder. */
export type NoticeCell = string | { image: string };

export interface NoticeItem {
  id: string;
  title: string;
  detail?: string;
  url?: string;
  /** Before and after, one row per thing that changed. */
  rows?: { label: string; before?: NoticeCell; after?: NoticeCell }[];
  actions?: NoticeAction[];
}

export interface Notice {
  severity: "error" | "warning" | "info";
  title: string;
  detail?: string;
  url?: string;
  /** The script it came from, without a sync tool's `<layer>--` prefix. */
  source: string;
  /** The page's column headings over each item's rows, like ["Backup", "Library now"]. */
  columns?: [string, string];
  items?: NoticeItem[];
  /** Buttons for the whole page rather than one item. */
  actions?: NoticeAction[];
}

const SEVERITIES = new Set(["error", "warning", "info"]);
const ID = /^[\w.:-]{1,200}$/;

export const sourceName = (file: string) => file.replace(/^[^-]+--/, "");
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const link = (v: unknown) => (typeof v === "string" && /^https?:\/\//.test(v) ? v : undefined);

function actions(list: unknown): NoticeAction[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const out = list.flatMap((a: any): NoticeAction[] => {
    if (!a || typeof a.id !== "string" || !ID.test(a.id) || !text(a.label)) return [];
    return [{
      id: a.id, label: text(a.label)!,
      ...(a.tone === "primary" || a.tone === "danger" ? { tone: a.tone } : {}),
      ...(text(a.confirm) ? { confirm: text(a.confirm) } : {}),
      ...(text(a.busy) ? { busy: text(a.busy) } : {}),
      ...(a.selected === true ? { selected: true } : {}),
    }];
  });
  return out.length ? out : undefined;
}

function cell(v: unknown): NoticeCell | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v && typeof (v as any).image === "string" && safeName((v as any).image)) return { image: (v as any).image };
  return undefined;
}

function items(list: unknown): NoticeItem[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const seen = new Set<string>();
  return list.flatMap((i: any): NoticeItem[] => {
    if (!i || typeof i.id !== "string" || !ID.test(i.id) || seen.has(i.id) || !text(i.title)) return [];
    seen.add(i.id);
    const rows = Array.isArray(i.rows)
      ? i.rows.flatMap((r: any) => (r && text(r.label) ? [{ label: text(r.label)!, ...(cell(r.before) !== undefined ? { before: cell(r.before) } : {}), ...(cell(r.after) !== undefined ? { after: cell(r.after) } : {}) }] : []))
      : [];
    return [{
      id: i.id, title: text(i.title)!,
      ...(text(i.detail) ? { detail: text(i.detail) } : {}),
      ...(link(i.url) ? { url: i.url } : {}),
      ...(rows.length ? { rows } : {}),
      ...(actions(i.actions) ? { actions: actions(i.actions) } : {}),
    }];
  });
}

/**
 * Whether these notices offer a button: an item's (`target` is its id), the page's own (no
 * target), or a page button with `selected` run on several items that each offer it (a list).
 */
export function offers(notices: Notice[], action: string, target?: string | string[]): boolean {
  const onItem = (id: string) => notices.some((n) => n.items?.some((i) => i.id === id && i.actions?.some((a) => a.id === action)));
  if (typeof target === "string") return onItem(target);
  if (!target) return notices.some((n) => n.actions?.some((a) => a.id === action && !a.selected));
  return target.length > 0 && notices.some((n) => n.actions?.some((a) => a.id === action && a.selected)) && target.every(onItem);
}

/** The ids a button runs on, from a request's `item` or `items`; a list of anything but ids is no target. */
export function actTarget(body: { item?: unknown; items?: unknown }): string | string[] | undefined {
  if (typeof body.item === "string") return body.item;
  if (Array.isArray(body.items) && body.items.length <= 1000 && body.items.every((i) => typeof i === "string" && ID.test(i))) return [...new Set(body.items as string[])];
  return undefined;
}

/** A script's output as notices, or one warning saying what was wrong with it. */
export function parseNotices(source: string, stdout: string): Notice[] {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { parsed = undefined; }
  if (!Array.isArray(parsed)) return [{ severity: "warning", title: `The ${source} notices script printed something other than a JSON array`, source }];
  return parsed.flatMap((n: any) => {
    if (!n || typeof n.title !== "string" || !n.title.trim()) return [];
    const columns = Array.isArray(n.columns) && n.columns.length === 2 && n.columns.every((c: unknown) => typeof c === "string") ? n.columns as [string, string] : undefined;
    const list = items(n.items);
    return [{
      severity: SEVERITIES.has(n.severity) ? n.severity : "info",
      title: n.title.trim(),
      ...(text(n.detail) ? { detail: text(n.detail) } : {}),
      ...(link(n.url) ? { url: n.url } : {}),
      source,
      ...(list ? { items: list, ...(columns ? { columns } : {}) } : {}),
      ...(list && actions(n.actions) ? { actions: actions(n.actions) } : {}),
    }];
  });
}

function scripts(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir).sort(); } catch { return []; }
  return names.filter((name) => {
    if (name.startsWith(".")) return false;
    try {
      const path = join(dir, name);
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch { return false; }
  });
}

/** Where a source's script keeps the pictures its page shows; made on first use. */
export function filesDir(source: string, root = NOTICE_FILES_DIR): string {
  const dir = join(root, source.replace(/[^\w.-]/g, "_"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

const env = (source: string, filesRoot: string) => ({ ...process.env, SWITCHYARD_NOTICE_FILES: filesDir(source, filesRoot) });

async function readScript(dir: string, name: string, filesRoot: string): Promise<Notice[]> {
  const source = sourceName(name);
  try {
    const { stdout } = await run(join(dir, name), [], { timeout: SCRIPT_TIMEOUT_MS, maxBuffer: 1 << 22, env: env(source, filesRoot) });
    return parseNotices(source, stdout);
  } catch (e: any) {
    const why = e?.killed ? "took too long" : `failed${e?.code != null ? ` (exit ${e.code})` : ""}`;
    return [{ severity: "warning" as const, title: `The ${source} notices script ${why}`, detail: String(e?.stderr ?? "").trim().split("\n")[0] || undefined, source }];
  }
}

export async function readNotices(dir = NOTICES_DIR, filesRoot = NOTICE_FILES_DIR): Promise<Notice[]> {
  const all = await Promise.all(scripts(dir).map((name) => readScript(dir, name, filesRoot)));
  return all.flat();
}

const safeName = (name: string) => PAGE_IMAGE.test(name) && !name.startsWith("/") && !name.split(/[\\/]/).includes("..");

/** The file behind a page picture, only when it's an image inside the source's own folder. */
export function noticeFile(source: string, name: string, root = NOTICE_FILES_DIR): string | undefined {
  if (!safeName(name)) return undefined;
  try {
    const dir = realpathSync(filesDir(source, root));
    const path = realpathSync(join(dir, name));
    const inside = relative(dir, path);
    return inside && !inside.startsWith(`..${sep}`) && inside !== ".." && statSync(path).isFile() && PAGE_IMAGE.test(extname(path)) ? path : undefined;
  } catch { return undefined; }
}

/** The notices with one source's swapped for fresh ones, in the same place in the list. */
export function swapSource(current: Notice[], source: string, fresh: Notice[]): Notice[] {
  const out: Notice[] = [];
  let placed = false;
  for (const n of current) {
    if (n.source !== source) out.push(n);
    else if (!placed) { out.push(...fresh); placed = true; }
  }
  return placed ? out : [...out, ...fresh];
}

/** Reads the notices now and every 15 minutes, and calls onChange when they differ from last time. */
export class NoticeBoard {
  current: Notice[] = [];
  private timer?: NodeJS.Timeout;
  private reading?: Promise<void>;
  private readonly onChange: (notices: Notice[]) => void;
  private readonly read: () => Promise<Notice[]>;
  private readonly dir: string;
  private readonly filesRoot: string;
  // One action at a time per source, so a script never races itself over its own state.
  private readonly acting = new Map<string, Promise<unknown>>();

  constructor(onChange: (notices: Notice[]) => void, read?: () => Promise<Notice[]>, dir = NOTICES_DIR, filesRoot = NOTICE_FILES_DIR) {
    this.onChange = onChange;
    this.dir = dir;
    this.filesRoot = filesRoot;
    this.read = read ?? (() => readNotices(this.dir, this.filesRoot));
  }

  start(): void {
    this.refresh();
    this.timer = setInterval(() => this.refresh(), EVERY_MS);
  }

  stop(): void { clearInterval(this.timer); }

  refresh(): Promise<void> {
    this.reading ??= this.read().then((next) => this.set(next), (e) => console.error("switchyard: couldn't read notices", e)).finally(() => { this.reading = undefined; });
    return this.reading;
  }

  private set(next: Notice[]): void {
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next;
    this.onChange(next);
  }

  /**
   * Runs one of a page's buttons: `<script> act <action> [<item>…]`. Only buttons the source's
   * current notices offer can run. Its notices are read again afterwards, so a handled item leaves
   * the page. Resolves to the script's message, if it printed {"message": "…"}.
   */
  act(source: string, action: string, item?: string | string[]): Promise<{ message?: string }> {
    if (!offers(this.current.filter((n) => n.source === source), action, item)) return Promise.reject(Object.assign(new Error("That button isn't on the page any more"), { status: 409 }));
    const name = scripts(this.dir).find((n) => sourceName(n) === source);
    if (!name) return Promise.reject(Object.assign(new Error(`No notices script for ${source}`), { status: 404 }));

    const previous = this.acting.get(source) ?? Promise.resolve();
    const done = previous.catch(() => {}).then(async () => {
      try {
        const { stdout } = await run(join(this.dir, name), ["act", action, ...[item ?? []].flat()], { timeout: ACTION_TIMEOUT_MS, maxBuffer: 1 << 22, env: env(source, this.filesRoot) });
        let message: string | undefined;
        try { message = text(JSON.parse(stdout)?.message); } catch {}
        return { ...(message ? { message } : {}) };
      } catch (e: any) {
        const why = e?.killed ? "took too long" : String(e?.stderr ?? "").trim().split("\n").at(-1) || `failed${e?.code != null ? ` (exit ${e.code})` : ""}`;
        throw new Error(why);
      } finally {
        const fresh = await readScript(this.dir, name, this.filesRoot);
        this.set(swapSource(this.current, source, fresh));
      }
    });
    this.acting.set(source, done);
    void done.finally(() => { if (this.acting.get(source) === done) this.acting.delete(source); }).catch(() => {});
    return done;
  }
}
