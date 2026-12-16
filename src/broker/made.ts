// What each conversation made or was handed: PRs and issues it opened or the user linked, Slack
// threads and Notebook docs shared in it, its Pages and Choices boards, and files it created. Histories
// are read incrementally and the result kept on disk, so a refresh reads only new events.
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import { createdPrs, parse as parseLink, sharedDocs } from "./github.ts";
import { HOME, SESSION_STATE_DIR, SRC, STATE_DIR } from "./paths.ts";
import { Pages } from "./page.ts";
import { Choices } from "./choices.ts";
import { NOTE } from "./transcript.ts";

export type MadeKind = "pr" | "issue" | "doc" | "page" | "choices" | "file";

export interface Made {
  kind: MadeKind;
  /** Where it opens: the PR or doc, the board's page, or the file's absolute path. */
  url: string;
  title?: string;
  /** The session that made it, which may be one of the conversation's helpers. */
  sessionId: string;
  /** For a Page or Choices board, what POST /api/sessions/<sessionId>/canvas-reopen takes. */
  instanceId?: string;
  /** "made" when the conversation created it, "linked" when it was handed it. */
  how: "made" | "linked";
  at?: string;
}

/** What one history shows so far, and how far it has been read. */
export interface Scanned {
  offset: number;
  found: Made[];
  /** Tool calls that create a PR or issue, by id, waiting for the output that names it. */
  creating: Record<string, string>;
}

const CREATES = /gh pr create|gh issue create|create_pull_request|create_issue|gh-stack|gh stack/;
const GITHUB_REF = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+/g;

export const emptyScan = (): Scanned => ({ offset: 0, found: [], creating: {} });

/** Notes what one history event shows. */
export function scanEvent(s: Scanned, e: any, sessionId: string): void {
  const d = e?.data ?? {};
  const add = (m: Omit<Made, "sessionId" | "at">) => {
    if (!s.found.some((f) => f.url === m.url)) s.found.push({ ...m, sessionId, ...(e.timestamp ? { at: e.timestamp } : {}) });
  };

  // Only what the user typed counts as handing it a link: other sessions' messages name their own
  // work, and Switchyard's notes repeat the effort's links.
  if (e.type === "user.message" && !d.source && typeof d.content === "string" && !/^(<peer_message|\(Switchyard)/.test(d.content)) {
    const typed = d.content.replace(NOTE, "");
    for (const url of typed.match(GITHUB_REF) ?? []) add({ kind: parseLink(url)!.kind, url, how: "linked" });
    for (const url of sharedDocs(typed)) add({ kind: "doc", url, how: "linked" });
  }
  if (e.type === "tool.execution_start" && d.toolCallId) {
    const command = typeof d.arguments?.command === "string" ? d.arguments.command : d.toolName;
    if (typeof command === "string" && CREATES.test(command)) s.creating[d.toolCallId] = command;
    const path = d.toolName === "create" && typeof d.arguments?.path === "string" ? d.arguments.path : undefined;
    // Files under ~/src belong to a repo and reach the user through its PR.
    if (path?.startsWith(`${HOME}/`) && !path.startsWith(`${SRC}/`)) add({ kind: "file", url: path, title: basename(path), how: "made" });
  }
  if (e.type === "tool.execution_complete" && d.toolCallId in s.creating) {
    const command = s.creating[d.toolCallId];
    delete s.creating[d.toolCallId];
    const output = [d.result?.content, d.result?.detailedContent].filter((x) => typeof x === "string").join("\n");
    for (const url of createdPrs(command, output)) add({ kind: "pr", url, how: "made" });
    if (/issue create|create_issue/.test(command)) for (const url of output.match(GITHUB_REF) ?? []) if (url.includes("/issues/")) add({ kind: "issue", url, how: "made" });
  }
}

const TYPE = Buffer.from('"type":"');
const WANTED = ["user.message", "tool.execution_start", "tool.execution_complete"].map((t) => Buffer.from(`"type":"${t}"`));

/**
 * Whether a raw history line could hold anything scanEvent notes, checked on its bytes so the many
 * lines that can't are never decoded.
 */
export function worthParsing(line: Buffer, s: Scanned): boolean {
  const head = line.subarray(0, 200);
  if (!head.includes(TYPE) || !WANTED.some((w) => head.includes(w))) return false;
  if (head.includes(WANTED[0])) return line.includes("github.com") || line.includes("slack.com");
  if (head.includes(WANTED[1])) return line.includes("create") || line.includes("stack");
  return Object.keys(s.creating).length > 0 && line.includes("github.com");
}

/** Reads a history from where the last scan stopped, up to its last whole line. */
export async function scanFile(file: string, s: Scanned, sessionId: string): Promise<void> {
  let size: number;
  try { size = statSync(file).size; } catch { return; }
  if (size < s.offset) Object.assign(s, emptyScan());
  if (size === s.offset) return;
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let carry = Buffer.alloc(0);
    let pos = s.offset;
    while (pos < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - pos), pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      let start = 0;
      for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, start)) {
        const line = chunk.subarray(start, nl);
        start = nl + 1;
        if (!worthParsing(line, s)) continue;
        try { scanEvent(s, JSON.parse(line.toString("utf8")), sessionId); } catch {}
      }
      s.offset += start;
      carry = Buffer.from(chunk.subarray(start));
    }
  } finally {
    await fh.close();
  }
}

/** The Pages and Choices boards a session opened, from Switchyard's canvas folders. */
export function boards(sessionId: string, stateDir = STATE_DIR): Made[] {
  const out: Made[] = [];
  for (const [dir, kind, url] of [["pages", "page", Pages.url], ["canvases", "choices", Choices.url]] as const) {
    const folder = join(stateDir, dir, sessionId.replace(/[^\w-]/g, "_"));
    let names: string[] = [];
    try { names = readdirSync(folder).filter((n) => n.endsWith(".json")); } catch { continue; }
    for (const name of names) {
      const instanceId = name.slice(0, -5);
      let title: string | undefined;
      let at: string | undefined;
      try {
        at = statSync(join(folder, name)).mtime.toISOString();
        title = JSON.parse(readFileSync(join(folder, name), "utf8")).title;
      } catch {}
      out.push({ kind, url: url(sessionId, instanceId), title: title || instanceId, sessionId, instanceId, how: "made", at });
    }
  }
  return out;
}

/** What's in a session's own files folder, where sessions keep what they make for the user. */
function sessionFiles(sessionId: string): Made[] {
  const dir = join(SESSION_STATE_DIR, sessionId, "files");
  try {
    return readdirSync(dir).filter((n) => !n.startsWith(".")).map((n) => ({ kind: "file" as const, url: join(dir, n), title: n, sessionId, how: "made" as const, at: statSync(join(dir, n)).mtime.toISOString() }));
  } catch {
    return [];
  }
}

interface IndexFile { scans: Record<string, Scanned>; titles: Record<string, string> }

/** The scanned histories and the disk-backed lists, kept fresh by refresh(). */
export class MadeIndex {
  private data: IndexFile = { scans: {}, titles: {} };
  private extra = new Map<string, Made[]>();
  private running?: Promise<void>;
  private lastAt = 0;
  private dirty = false;
  private readonly file: string;

  constructor(file = join(STATE_DIR, "made.json")) {
    this.file = file;
    try { this.data = { ...this.data, ...JSON.parse(readFileSync(file, "utf8")) }; } catch {}
  }

  /** Everything known about a session, without touching the disk. */
  of(sessionId: string): Made[] {
    const scanned = (this.data.scans[sessionId]?.found ?? []).filter((m) => m.kind !== "file" || existsSync(m.url));
    return [...scanned, ...(this.extra.get(sessionId) ?? [])].map((m) => (m.title || !this.data.titles[m.url] ? m : { ...m, title: this.data.titles[m.url] }));
  }

  title(url: string, title: string | undefined): void {
    if (!title || this.data.titles[url] === title) return;
    this.data.titles[url] = title;
    this.dirty = true;
  }

  /** PR and issue links with no title yet. */
  untitled(): string[] {
    return [...new Set(Object.values(this.data.scans).flatMap((s) => s.found).filter((m) => (m.kind === "pr" || m.kind === "issue") && !this.data.titles[m.url]).map((m) => m.url))];
  }

  /**
   * Reads new history and the boards and files folders of each session, at most every few seconds.
   */
  refresh(sessions: { id: string; file: string }[], minGapMs = 5000): Promise<void> {
    if (this.running) return this.running;
    if (Date.now() - this.lastAt < minGapMs) return Promise.resolve();
    this.running = (async () => {
      let read = false;
      for (const { id, file } of sessions) {
        const s = (this.data.scans[id] ??= emptyScan());
        const from = s.offset;
        await scanFile(file, s, id);
        read ||= s.offset !== from;
        this.extra.set(id, [...boards(id), ...sessionFiles(id)]);
      }
      const ids = new Set(sessions.map((x) => x.id));
      for (const id of Object.keys(this.data.scans)) if (!ids.has(id)) { delete this.data.scans[id]; this.extra.delete(id); read = true; }
      if (read || this.dirty) this.save();
    })().finally(() => { this.running = undefined; this.lastAt = Date.now(); });
    return this.running;
  }

  save(): void {
    this.dirty = false;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data));
    renameSync(tmp, this.file);
  }
}

/** A session as grouping and search see it. */
export interface Conv { id: string; effortId: string; parentId?: string; startedBy?: string; adoptedBy?: string; title: string; closedAt?: string; lastActiveAt: string; createdAt: string }

/** The chain of sessions each one works for, nearest first: the lead that took it on, else its creator. */
function chains(sessions: Conv[]): Map<string, string[]> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const up = (s: Conv) => [s.adoptedBy, s.parentId, s.startedBy].map((id) => id && byId.get(id)).find(Boolean) as Conv | undefined;
  return new Map(sessions.map((s) => {
    const chain: string[] = [];
    for (let at = up(s); at && at.id !== s.id && !chain.includes(at.id); at = up(at)) chain.push(at.id);
    return [s.id, chain];
  }));
}

/** The conversation each session belongs to: the top of its chain, or itself. */
export function conversations(sessions: Conv[]): Map<string, string> {
  return new Map([...chains(sessions)].map(([id, chain]) => [id, chain.at(-1) ?? id]));
}

/** The session and every helper working for it, however far down. */
export function family(id: string, sessions: Conv[]): string[] {
  return [...chains(sessions)].filter(([sid, chain]) => sid === id || chain.includes(id)).map(([sid]) => sid);
}

type EffortLinks = { id: string; scratch?: boolean; leadId?: string; links: string[]; linkNotes?: Record<string, { title?: string; sessionId?: string; at: string }> };

/**
 * An effort's links as artifacts of the session they were shared in, or of the effort's lead or else its
 * first conversation when nothing says who. Links some history already shows are left to that history.
 */
export function effortLinks(effort: EffortLinks, sessions: Conv[], known: Set<string>): Made[] {
  if (effort.scratch) return [];
  const tops = sessions.filter((s) => s.effortId === effort.id && !s.adoptedBy && !s.parentId && !s.startedBy).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const fallback = effort.leadId ?? tops[0]?.id;
  return effort.links.flatMap((url): Made[] => {
    const note = effort.linkNotes?.[url];
    const sessionId = note?.sessionId ?? fallback;
    if (known.has(url) || !sessionId) return [];
    return [{ kind: parseLink(url)?.kind ?? "doc", url, ...(note?.title ? { title: note.title } : {}), sessionId, how: "linked", ...(note?.at ? { at: note.at } : {}) }];
  });
}

const ORDER: MadeKind[] = ["pr", "issue", "doc", "page", "choices", "file"];

/** What a conversation and its helpers made, one entry per link or file, by kind and then newest first. */
export function madeBy(id: string, sessions: Conv[], made: Made[]): Made[] {
  const ids = new Set(family(id, sessions));
  const seen = new Set<string>();
  return made.filter((m) => ids.has(m.sessionId) && !seen.has(m.url) && seen.add(m.url))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (b.at ?? "").localeCompare(a.at ?? ""));
}

/** How many things each session and its helpers made, counting each link or file once. */
export function madeCounts(sessions: Conv[], made: Made[]): Map<string, number> {
  const ch = chains(sessions);
  const urls = new Map<string, Set<string>>();
  for (const m of made) {
    for (const id of [m.sessionId, ...(ch.get(m.sessionId) ?? [])]) {
      if (!urls.has(id)) urls.set(id, new Set());
      urls.get(id)!.add(m.url);
    }
  }
  return new Map([...urls].map(([id, set]) => [id, set.size]));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How well a query names something, from 0 (not at all) to 100 (its exact PR number or URL). */
export function score(query: string, title: string | undefined, url?: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const target = url ? parseLink(url) : undefined;
  if (target) {
    const asked = parseLink(q);
    if (asked && asked.repo.toLowerCase() === target.repo.toLowerCase() && asked.number === target.number) return 100;
    const ref = /^(?:([\w.-]+\/)?([\w.-]+))?#(\d+)$/.exec(q) ?? (/^\d+$/.test(q) ? [q, undefined, undefined, q] : undefined);
    if (ref && Number(ref[3]) === target.number && (!ref[2] || target.repo.toLowerCase().endsWith(`${ref[1] ?? "/"}${ref[2]}`))) return 95;
  }
  if (url && url.toLowerCase().replace(/\/$/, "") === q.replace(/\/$/, "")) return 100;
  const t = (title ?? "").toLowerCase();
  if (t === q) return 90;
  if (t.startsWith(q)) return 80;
  const words = q.split(/\s+/);
  if (words.every((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(w)}`, "u").test(t))) return 70;
  if (words.every((w) => t.includes(w))) return 50;
  if (url && q.length >= 4 && url.toLowerCase().includes(q)) return 30;
  return 0;
}

export interface Hit {
  kind: MadeKind | "conversation";
  title: string;
  url?: string;
  /** The session it's from; for a conversation hit, that session itself. */
  sessionId: string;
  instanceId?: string;
  /** The conversation it belongs to, which may be the session itself. */
  conversation: { id: string; title: string; closed: boolean };
  at?: string;
  score: number;
}

/** Conversations, open and closed, and everything they made, best match first; open work wins ties, then newer. */
export function search(query: string, sessions: Conv[], made: Made[], limit = 50): Hit[] {
  const top = conversations(sessions);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const conv = (sessionId: string) => {
    const c = byId.get(top.get(sessionId) ?? sessionId);
    return c ? { id: c.id, title: c.title, closed: !!c.closedAt } : undefined;
  };
  const hits: Hit[] = [];
  for (const s of sessions) {
    const n = score(query, s.title);
    if (n) hits.push({ kind: "conversation", title: s.title, sessionId: s.id, conversation: conv(s.id)!, at: s.lastActiveAt, score: n });
  }
  const seen = new Set<string>();
  for (const m of made) {
    const c = conv(m.sessionId);
    const n = c && score(query, m.title, m.url);
    if (!c || !n || seen.has(`${c.id} ${m.url}`)) continue;
    seen.add(`${c.id} ${m.url}`);
    hits.push({ kind: m.kind, title: m.title ?? m.url, url: m.url, sessionId: m.sessionId, ...(m.instanceId ? { instanceId: m.instanceId } : {}), conversation: c, at: m.at, score: n });
  }
  return hits.sort((a, b) => b.score - a.score || +a.conversation.closed - +b.conversation.closed || (b.at ?? "").localeCompare(a.at ?? "")).slice(0, limit);
}
