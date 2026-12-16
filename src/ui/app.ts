import { Component, render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { liveEvents } from "./live.ts";
import { followAfterScroll, scrollKey } from "./follow.ts";
import { RANK, rollup } from "./folded.ts";
import type { Status } from "./folded.ts";
import { foldScheduledRuns, lastShown, mergeItems, waitingNames } from "./thread.ts";
import { choiceForKey, choiceLabel, markVerdict, unmarked } from "./ask.ts";
import { bareRef, fillRef, type RefInfo } from "./refs.ts";
import { fileName, findPaths, wholePath } from "./paths.ts";
import { crowded, onScreen, peerFrom, previewLine, prompts, stepTick } from "./timeline.ts";
import { appLink, deepLink, effortLink, MAIN, owningWindow, popOutName, popOutOf, sessionLink, type PopOut } from "./links.ts";
import { docLabel, isWorkItem, parseDocInput } from "./docs.ts";
import { LANES, linkLane, sessionLane, watchingPr, watchLabel, type Lane } from "./board.ts";
import { freshCanvases } from "./canvases.ts";
import { ask, badge, barOrder, creatorOf, doing, firstAsk, hasList, inboxOpens, inView, moveTab, nestUnder, orderToSave, nextOf, railOrder, shortenLinks, tabFor, want, type Ask, type Tab, type Want } from "./rail.ts";
import { SHORTCUTS, effortIndex, sawSession, shortcut, shortcutFor, stepIn, withKeys, type ShortcutId } from "./keys.ts";
import { expand, isLong, lineCount, newPaste, preview, type Paste } from "./paste.ts";
import { hold, holdReason, loadPictures, savePictures, sendingWhile, wouldLose } from "./keep.ts";
import { ShellPane } from "./shell.ts";
import { AppFrame } from "../next/addons.ts";
import { askOk, askText, DialogBox, Dialogs, inSecretCard, secretCardStops, tell } from "./dialog.ts";

// ---- types shared with the broker (kept loose on purpose) ----
interface Effort { id: string; name: string; dir: string; links: string[]; linkNotes?: Record<string, { title?: string; sessionId?: string; at: string }>; scratch?: boolean; merging?: Record<string, string>; goal?: Goal; area?: boolean; under?: string; leadId?: string; createdAt: string }
// An effort's goal and its decisions; see src/broker/goals.ts.
interface Goal { text: string; doneWhen?: string; steps?: { text: string; done: boolean }[]; status: "active" | "met" | "dropped"; updatedAt: string; sessionId?: string }
interface Decision { id: string; effortId: string; at: string; kind: "answer" | "plan" | "goal" | "recorded"; text: string; question?: string; why?: string; sessionId?: string; by: "user" | "agent"; areaWide?: boolean }
// Scratch and Automation runs hold unrelated one-off work, so they keep no goal.
const keepsGoals = (e: Effort) => !e.scratch && e.id !== "automations";
interface Canvas { instanceId: string; title: string; url?: string; status?: string; closed?: boolean; from?: string }
interface Outgoing { id?: string; messageId?: string; text: string; delivery: "next" | "after" }

// Text to put in a session's composer: a queued message taken back, or the message a rewind or
// fork starts from. Kept here so a composer that hasn't mounted yet (a fresh fork) still gets it.
const drafts = new Map<string, string>();
const draftPictures = new Map<string, { name: string; mimeType: string; data: string }[]>();
// Unsent text is kept per session, so switching away, reloading or closing the window loses nothing.
const draftKey = (sessionId?: string) => `switchyard:draft:${sessionId ?? "new"}`;
const pastesKey = (sessionId?: string) => `switchyard:pastes:${sessionId ?? "new"}`;
// Whether a session has unsent text or a paste, for the pencil on its row. Pictures live in
// IndexedDB and aren't counted. The composer fires DRAFTS_CHANGED when this flips for its session.
const hasDraft = (sessionId: string) => !!localStorage.getItem(draftKey(sessionId))?.trim() || !!localStorage.getItem(pastesKey(sessionId));
const DRAFTS_CHANGED = "switchyard:drafts-changed";
function useDrafts() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    addEventListener(DRAFTS_CHANGED, f);
    addEventListener("storage", f);
    return () => { removeEventListener(DRAFTS_CHANGED, f); removeEventListener("storage", f); };
  }, []);
}
const PENCIL = html`<svg aria-hidden="true" viewBox="0 0 12 12" width="11" height="11"><path d="M8.2 1.6l2.2 2.2-6.1 6.1-2.8.6.6-2.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`;
const DraftMark = ({ n = 1 }: { n?: number }) => {
  const said = n > 1 ? `${n} unsent drafts` : "Unsent draft";
  return html`<span class="draft-mark" role="img" aria-label=${said} title=${said}>${PENCIL}${n > 1 && html`<span class="n">${n}</span>`}</span>`;
};
const checksHiddenKey = (id: string) => `switchyard:checks-hidden:${id}`;
const canvasPaneKey = (sessionId: string) => `switchyard:canvas-pane:${sessionId}`;

// Reduce Motion trades bouncing for fading; this keeps the full animation for people who turned it
// on for speed rather than comfort.
const MOTION_KEY = "switchyard:motion";
// index.html reads this key and applies the theme; see window.switchyardTheme there.
const THEME_KEY = "switchyard:theme";
const THEME_RULE = /^(?::root,\s*)?\[data-theme="([\w-]+)"\]$/;
// The themes theme.css holds, built-in and your own (see src/broker/themes.ts), each named by its
// --theme-name. Night yard and Daylight come first, since Match macOS switches between them.
function themes(): [id: string, label: string][] {
  const found = new Map<string, string>();
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSImportRule && rule.styleSheet) walk(rule.styleSheet.cssRules);
      if (!(rule instanceof CSSStyleRule)) continue;
      const id = THEME_RULE.exec(rule.selectorText)?.[1];
      if (!id) continue;
      const name = rule.style.getPropertyValue("--theme-name").trim().replace(/^(["'])(.*)\1$/, "$2");
      if (name || !found.has(id)) found.set(id, name || id);
    }
  };
  for (const sheet of document.styleSheets) walk(sheet.cssRules);
  const first = ["night", "daylight"].filter((id) => found.has(id));
  return [["system", "Match macOS"], ...[...first, ...[...found.keys()].filter((id) => !first.includes(id))].map((id): [string, string] => [id, found.get(id)!])];
}
// A page can ask for notification permission but never give it back, so turning them off is
// Switchyard's own switch, kept on top of Edge's permission.
const MUTE_KEY = "switchyard:notifications-off";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
// Where a session's to-dos show: a track of stations under its header, or a column beside the thread.
const TODO_LAYOUT_KEY = "switchyard:todo-layout";
type TodoLayout = "track" | "column";
const todoLayoutChanged = new Set<() => void>();
const todoLayout = (): TodoLayout => localStorage.getItem(TODO_LAYOUT_KEY) === "column" ? "column" : "track";
const setTodoLayout = (v: TodoLayout) => {
  v === "column" ? localStorage.setItem(TODO_LAYOUT_KEY, v) : localStorage.removeItem(TODO_LAYOUT_KEY);
  todoLayoutChanged.forEach((f) => f());
};
function useTodoLayout(): TodoLayout {
  const [v, setV] = useState(todoLayout);
  useEffect(() => {
    const f = () => setV(todoLayout());
    todoLayoutChanged.add(f);
    addEventListener("storage", f);
    return () => { todoLayoutChanged.delete(f); removeEventListener("storage", f); };
  }, []);
  return v;
}
document.documentElement.classList.toggle("motion", localStorage.getItem(MOTION_KEY) === "full");
const setDraft = (sessionId: string, text: string, images: { name: string; mimeType: string; data: string }[] = []) => {
  drafts.set(sessionId, text);
  draftPictures.set(sessionId, images);
  window.dispatchEvent(new CustomEvent("switchyard:draft", { detail: { sessionId } }));
};
interface QuietHours { on: boolean; start: string; end: string; weekends: boolean }
interface BrokerSettings { keepAwake: boolean; checkBack: boolean; quietHours: QuietHours; push?: { on: boolean }; barOrder?: string[] }
interface Change { sha: string; subject: string; summary: string; date: string; images: string[] }
interface Question { requestId: string; kind: "ask" | "form" | "plan" | "permission"; text: string; ts: string; fallback?: { answer: string; deadline: string } }
interface Watch { id: string; name: string; status?: string; failed: boolean; everyMs: number; checkedAt?: string; changedAt?: string; until?: string }
/** A scheduled prompt (/every, /after): unlike a watch, each run wakes the session. */
interface Prompt { id: number; when: string; next: string; text: string }
/** A Page pinned to the icon bar (store.ts AddOn, with what hub.ts addons() adds). */
interface AddOn { id: string; kind: "page" | "app" | "items"; sessionId?: string; instanceId?: string; name: string; icon?: string; description?: string; count?: number; rev?: number; gone?: boolean; error?: string; disabled?: boolean }
interface Session { queued?: { reason: "memory"; since: string; level: number; availablePct: number }; lead?: boolean; adoptedBy?: string; askingLead?: number; watches?: Watch[]; questions?: Question[]; prWatch?: { url: string; goal: string; state: string; blockedReason?: string; summary?: string }; held?: { name: string; next: string }[]; id: string; effortId: string; parentId?: string; title: string; status: Status; intent?: string; subagentsRunning: number; subagents?: { name: string; detail?: string; agentId?: string }[]; turnOver?: boolean; turnLive?: boolean; waitingOnSubagents?: boolean; waitingOnShells?: string[]; background?: string[]; resultWaiting?: string; quiet?: boolean; unread?: boolean; mode?: "autopilot" | "interactive" | "plan"; startedBy?: string; topic?: string; startedIn?: string; userAt?: string; viewedAt?: string; wake?: boolean; todos?: Todos; pending: number; live: boolean; schedules?: number; cloud?: CloudTask[]; remote?: Remote; model?: string; effort?: string; context?: string; outbox?: Outgoing[]; elsewhere?: number; needsAuth: string[]; canvases: Canvas[]; createdAt: string; lastActiveAt: string; closedAt?: string; prompts?: Prompt[] }

const queuedLabel = (q: NonNullable<Session["queued"]>) => `queued for memory since ${new Date(q.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} (${q.availablePct}% free then); starts once there's room`;
interface CloudTask { url: string; startedAt: string; running: boolean }
/** A session that runs in a Copilot cloud sandbox on `repo`. `ended` once closing it deleted the sandbox. */
interface Remote { repo: string; url?: string; ended?: boolean }
interface External { id: string; pid?: number; title: string; cwd: string; status: Status; live: boolean; processMB?: number; sessionsInProcess?: number; background?: boolean; lastActiveAt: string; closedAt?: string; effortId?: string }
interface Resources { level: number; availablePct: number; usedMB: number; totalMB: number; ok: boolean; ownMB: number; other: { count: number; mb: number }; biggest?: { name: string; pid: number; mb: number }; queued: string[] }
interface WindowRec { id: string; lastSeenAt: string }
interface AutomationRun { sessionId?: string; at: string; reason: string; error?: string; item?: string }
interface Automation { id: string; name: string; file: string; trigger: string; kind: string; prompt: string; error?: string; effort: string; paused: boolean; nextRunAt?: string; checkedAt?: string; problem?: string; skipped?: string; retryAt?: string; starting: boolean; blocking?: string; limitReached?: string; goesAhead?: boolean; runs: AutomationRun[] }
interface NoticeAction { id: string; label: string; tone?: "primary" | "danger"; confirm?: string; busy?: string; selected?: boolean }
type NoticeCell = string | { image: string };
interface NoticeItem { id: string; title: string; detail?: string; url?: string; rows?: { label: string; before?: NoticeCell; after?: NoticeCell }[]; actions?: NoticeAction[] }
interface Notice { severity: "error" | "warning" | "info"; title: string; detail?: string; url?: string; source: string; columns?: [string, string]; items?: NoticeItem[]; actions?: NoticeAction[] }
interface LocalServer { id: string; name: string; url: string; session?: string; detail?: string; up: boolean }
interface Item { kind: string; id: string; ts: string; agentId?: string; images?: number; superseded?: boolean; text?: string; name?: string; detail?: string; status?: string; streaming?: boolean; url?: string; question?: string; choices?: string[]; canvas?: string; exitCode?: number; scheduled?: number }
interface Permission { kind: string; title: string; intention?: string; command?: string; paths?: string[]; url?: string; tool?: string; args?: string; diff?: string; warning?: string; sessionLabel?: string }
interface Pending { requestId: string; kind: "ask" | "form" | "plan" | "permission"; question: string; relays?: { sessionId: string; requestId: string }[]; fallback?: { answer: string; deadline: number }; permission?: Permission; choices?: string[]; allowFreeform?: boolean; images?: { allowedMimeTypes: string[]; maxBytesPerImage: number; maxCount: number }; schema?: any; mode?: "form" | "url"; url?: string; actions?: string[]; recommended?: string; planContent?: string }
interface Detail { items: Item[]; pending: Pending[]; readOnly?: boolean; status?: Status }
interface Tally { tasks: number; interventions: number; steers: number; followups: number; answers: number; waitMs: number; oneShot: number }
interface Metrics { byEffort: Record<string, Tally>; bySession: Record<string, Tally> }
interface Cleanup { path: string; repo: string; branch: string; pr: number; prState: string; url: string; action: "remove" | "keep"; reason?: string }
interface LinkInfo { url: string; kind: string; repo?: string; number?: number; title?: string; state?: string; draft?: boolean; checks?: string; review?: string; next?: string; done?: boolean; mine?: boolean; error?: string }

// A page opened from another device, through `tailscale serve`. It isn't one of the Mac's windows,
// so it doesn't register as one, take links meant for one, or follow aerospace's focus.
const AWAY = location.hostname !== "127.0.0.1" && location.hostname !== "localhost";
// The main window, or a pop-out named after what it opened on (see links.ts).
const NAMED = new URLSearchParams(location.search).get("window") ?? MAIN;
const WINDOW = NAMED === MAIN || popOutOf(NAMED) ? NAMED : MAIN;
const POP = popOutOf(WINDOW);
// Windows used to be named after their AeroSpace workspace. One of those becomes the main window and
// keeps what it had open, unless the main window has its own already.
if (NAMED !== WINDOW) {
  const from = `switchyard:${NAMED}`, to = `switchyard:${MAIN}`;
  if (!AWAY && localStorage.getItem(to) === null) {
    for (const key of Object.keys(localStorage)) if (key === from || key.startsWith(`${from}:`)) localStorage.setItem(to + key.slice(from.length), localStorage.getItem(key)!);
  }
  const u = new URL(location.href);
  u.searchParams.set("window", MAIN);
  history.replaceState(null, "", u);
}
// A pop-out starts on what it was opened for, the first time it loads; a reload keeps where you went.
const POP_FRESH = !!POP && !AWAY && sessionStorage.getItem("switchyard:popped") !== WINDOW;
if (POP_FRESH) sessionStorage.setItem("switchyard:popped", WINDOW);
// A touchscreen without a keyboard: key hints mean nothing, and Enter starts a new line.
// Matches the broker's limit on a ! command.
const SHELL_LIMIT_S = 60;
const TOUCH = matchMedia("(hover: none) and (pointer: coarse)").matches;
// A shared link (/s/<id> or /e/<id>). Opened in a Switchyard window it shows there; opened anywhere
// else, such as a browser tab, it's handed to the window it belongs to.
const LINK = deepLink(location.pathname) ?? (POP_FRESH && POP && !("addonId" in POP) ? POP : undefined);
const copyLink = (url: string) => navigator.clipboard.writeText(url);
// The newest Switchyard commit this browser has read about in What's new.
const SEEN_VERSION_KEY = "switchyard:seen-version";
const PREFS_KEY = `switchyard:${WINDOW}`;
const ENDED_KEY = "switchyard:ended-terminals";
const TERMINAL = "__terminal__";
const AUTOMATIONS = "__automations__";
const EXTENSIONS = "__extensions__";
// An add-on's place, followed by its id: a Page pinned to the icon bar, filling the window.
const ADDON = "__addon__:";
// The effort automation runs go in unless an automation names another; the Automations row lists it.
const RUNS = "automations";
const IDLE_KEY = "switchyard:idle-open";
const WORKERS_KEY = "switchyard:workers-open";
// How long the pointer rests on a folded column before it opens, and lingers after leaving before it folds.
const KEEP_THREADS = 20;
// Long enough that a quick ⌘Tab away and back doesn't come back to a page mid-reload.
const AWAY_BEFORE_RELOAD_MS = 3000;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`/api/${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? res.statusText);
  return json;
};
const api = (method: string, path: string, body?: unknown) => (method === "GET" ? call(method, path) : sendingWhile(call(method, path, body)));
// Opens an effort, session or add-on in a window of its own, or brings that window forward.
const openPopOut = (p: PopOut) => api("POST", `windows/${encodeURIComponent(popOutName(p))}/focus`);

function PopOutButton({ of }: { of: PopOut }) {
  if (AWAY || WINDOW === popOutName(of)) return null;
  return html`<button class="ghost small" title="Its own window, which you can tile beside the app it's about" onClick=${() => openPopOut(of).catch(() => {})}>Open in new window</button>`;
}

// Parsing and sanitising markdown is the costliest part of a row, so each text's HTML is kept and
// reused, oldest dropped first. A reply still streaming is a new text on every token and is never
// shown again, so its texts aren't kept, or one long reply would push out every settled row.
const MD_KEEP = 1500;
// Agent output is untrusted, and it renders inside the app: no forms or controls that could post to
// the API, and no styling that could dress text up as Switchyard's own buttons.
const SANITIZE = { FORBID_TAGS: ["form", "button", "textarea", "select", "style", "dialog"], FORBID_ATTR: ["style", "form", "formaction"] };
const mdCache = new Map<string, { __html: string }>();
// breaks: a single newline is a line break, for text written as plain lines (questions, what the user types) rather than Markdown.
const md = (text = "", keep = true, breaks = false) => {
  const key = breaks ? `\u0000${text}` : text;
  let hit = mdCache.get(key);
  if (hit && keep) mdCache.delete(key);
  else if (!hit) hit = { __html: DOMPurify.sanitize(marked.parse(text, { async: false, breaks }) as string, SANITIZE) };
  if (!keep) return hit;
  mdCache.set(key, hit);
  if (mdCache.size > MD_KEEP) mdCache.delete(mdCache.keys().next().value!);
  return hit;
};

// The app window has no back button, so a link must never replace the app itself. A link to a
// session or effort Switchyard has shows it in this window instead, unless ⌘, Ctrl or Shift asks for a new one.
document.addEventListener("click", (e) => {
  const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!link || e.defaultPrevented || link.target || link.getAttribute("href")!.startsWith("#")) return;
  e.preventDefault();
  const to = e.metaKey || e.ctrlKey || e.shiftKey ? undefined : appLink(link.href, location);
  if (to && followLink(to)) return;
  window.open(link.href, "_blank", "noopener");
});
const gb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

// A message's HTML is set whole, so its bare PR and issue links, and choices that are only one, get
// their titles in place as they appear. A reply still streaming waits, so a half-typed address isn't looked up.
const refInfo = new Map<string, Promise<RefInfo | undefined>>();
const upgradeRefs = () => {
  const found: [HTMLElement, string][] = [];
  for (const el of document.querySelectorAll<HTMLElement>(":is(.msg, .md) a[href]:not([data-ref]), .choices .choice-label:not([data-ref])")) {
    if (el.closest(".streaming")) continue;
    el.dataset.ref = "";
    const text = el.textContent ?? "";
    const url = bareRef(el.getAttribute("href") ?? text.trim(), text);
    if (url) found.push([el, url]);
  }
  const missing = [...new Set(found.map(([, url]) => url))].filter((url) => !refInfo.has(url));
  if (missing.length) {
    const batch = call("POST", "refs", { urls: missing }).then((r) => r.refs as RefInfo[], () => [] as RefInfo[]);
    for (const url of missing) refInfo.set(url, batch.then((refs) => refs.find((r) => r.url === url)));
  }
  for (const [a, url] of found) refInfo.get(url)!.then((r) => { if (r?.title && a.isConnected) fillRef(a, r as RefInfo & { title: string }); });
};
let refsQueued = false;
new MutationObserver(() => {
  if (refsQueued) return;
  refsQueued = true;
  requestAnimationFrame(() => { refsQueued = false; upgradeRefs(); });
}).observe(document.body, { childList: true, subtree: true, attributeFilter: ["class"] });
// Local file paths a message names become links that open the file viewer, once the broker says
// the file is there. A container is scanned again only when its text changes, since links don't.
interface FileInfo { path: string; kind: "image" | "video" | "pdf" | "html" | "markdown" | "text" | "other" | "folder"; size: number }
const fileInfo = new Map<string, Promise<FileInfo | undefined>>();
const scannedText = new WeakMap<Element, string>();
const fileUrl = (sessionId: string, path: string) => `/api/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(path)}`;
const pathKey = (sessionId: string, path: string) => `${sessionId}\u0000${path}`;
const upgradePaths = () => {
  const found: { sessionId: string; node: Text | HTMLElement; paths: { start: number; path: string }[] }[] = [];
  for (const box of document.querySelectorAll<HTMLElement>(".transcript-body[data-session] :is(.msg, .md, .reasoning)")) {
    if (box.closest(".streaming") || scannedText.get(box) === box.textContent) continue;
    scannedText.set(box, box.textContent ?? "");
    const sessionId = box.closest<HTMLElement>("[data-session]")!.dataset.session!;
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => n instanceof Element && n.matches("pre, a, button, time, textarea, svg") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n instanceof HTMLElement && n.tagName === "CODE") {
        const path = wholePath(n.textContent ?? "");
        if (path) found.push({ sessionId, node: n, paths: [{ start: 0, path }] });
      } else if (n instanceof Text && n.parentElement?.tagName !== "CODE") {
        const paths = findPaths(n.data);
        if (paths.length) found.push({ sessionId, node: n, paths });
      }
    }
  }
  const missing = new Map<string, Set<string>>();
  for (const f of found) for (const { path } of f.paths) {
    if (fileInfo.has(pathKey(f.sessionId, path))) continue;
    if (!missing.has(f.sessionId)) missing.set(f.sessionId, new Set());
    missing.get(f.sessionId)!.add(path);
  }
  for (const [sessionId, paths] of missing) {
    const batch = call("POST", `sessions/${encodeURIComponent(sessionId)}/files`, { paths: [...paths] }).then((r) => r.files as FileInfo[], () => [] as FileInfo[]);
    for (const path of paths) fileInfo.set(pathKey(sessionId, path), batch.then((files) => files.find((f) => f.path === path)));
  }
  for (const f of found) {
    const text = f.node.textContent;
    void Promise.all(f.paths.map((p) => fileInfo.get(pathKey(f.sessionId, p.path))!)).then((infos) => {
      if (!f.node.isConnected || f.node.textContent !== text || f.node.parentElement?.closest("a")) return;
      // From the last path back, so splitting the text leaves the earlier offsets where they were.
      for (let i = f.paths.length - 1; i >= 0; i--) if (infos[i]) linkPath(f.node, f.paths[i].start, f.sessionId, infos[i]!);
    });
  }
};
function linkPath(node: Text | HTMLElement, start: number, sessionId: string, info: FileInfo) {
  const a = document.createElement("a");
  a.className = "file-link";
  a.href = fileUrl(sessionId, info.path);
  a.dataset.session = sessionId;
  a.dataset.file = JSON.stringify(info);
  a.title = info.kind === "folder" ? `Open ${fileName(info.path)} in Finder` : `Preview ${fileName(info.path)}`;
  if (node instanceof HTMLElement) {
    node.replaceWith(a);
    a.append(node);
    return;
  }
  const part = node.splitText(start);
  part.splitText(info.path.length);
  part.replaceWith(a);
  a.append(part);
}
let pathsQueued = false;
new MutationObserver(() => {
  if (pathsQueued) return;
  pathsQueued = true;
  requestAnimationFrame(() => { pathsQueued = false; upgradePaths(); });
}).observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ["class"] });
// Runs before the handler that opens links in a new window, so a plain click previews instead.
document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a.file-link") : null;
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  const info = JSON.parse(a.dataset.file!) as FileInfo;
  if (info.kind === "folder" && onThisMac) void call("POST", `sessions/${encodeURIComponent(a.dataset.session!)}/open`, { path: info.path });
  else showFile(a.dataset.session!, info, a);
}, true);
const onThisMac = location.hostname === "127.0.0.1" || location.hostname === "localhost";
const mins = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3_600_000).toFixed(1)}h`);
const isUrl = (s: string) => /^https?:\/\//.test(s.trim());

// A session waiting on a Copilot cloud task shows its light as a cloud, in the light's own color.
// Each state has its own shape as well as its color, so a light reads without telling colors
// apart: a question mark when it needs you, an exclamation mark when it failed, a turning arc while
// it works, a crescent moon while it's parked, and a plain dot otherwise. Sidebar rows use only the
// last three on the left (see doing in rail.ts); the question and exclamation marks go on the right.
function Signal({ status, title, cloud }: { status: Status | string; title?: string; cloud?: boolean }) {
  if (cloud) return html`<${CloudShape} class=${`sig sig-${status} cloud`} label=${title ?? `${status}, running in the cloud`} />`;
  const label = title ?? status;
  const shape = status === "waiting"
    ? html`<circle cx="6" cy="6" r="6" /><path class="glyph" d="M4.4 4.5a1.65 1.65 0 1 1 2.4 1.5c-.55.28-.8.62-.8 1.15v.25" /><circle class="glyph-dot" cx="6" cy="9.35" r=".85" />`
    : status === "failed"
    ? html`<circle cx="6" cy="6" r="6" /><path class="glyph" d="M6 3.1v3.7" /><circle class="glyph-dot" cx="6" cy="9.2" r=".9" />`
    : status === "running" || status === "starting" || status === "recovering"
    ? html`<circle cx="6" cy="6" r="2.4" /><path class="spin" d="M6 1.2a4.8 4.8 0 0 1 0 9.6" />`
    : status === "parked"
    ? html`<path d="M5.26 1.06A5 5 0 1 0 10.87 7.13A4.2 4.2 0 0 1 5.26 1.06Z" />`
    : html`<circle cx="6" cy="6" r="4.5" />`;
  return html`<svg class=${`sig sig-${status}`} viewBox="0 0 12 12" role=${label ? "img" : undefined} aria-label=${label || undefined} aria-hidden=${label ? undefined : "true"}>${label && html`<title>${label}</title>`}${shape}</svg>`;
}

function CloudShape({ class: cls, label }: { class: string; label?: string }) {
  return html`<svg class=${cls} viewBox="0 0 14 10" role=${label ? "img" : undefined} aria-label=${label || undefined} aria-hidden=${label ? undefined : "true"}>${label && html`<title>${label}</title>`}<circle cx="3.5" cy="6.5" r="3.5" /><circle cx="7.5" cy="4.5" r="4.5" /><circle cx="11" cy="7" r="3" /><rect x="3.5" y="6.5" width="7.5" height="3.5" /></svg>`;
}

// A sidebar row's right-hand mark: what the row wants from you. The row's own label says it in words.
function AskMark({ ask }: { ask?: Ask }) {
  if (!ask) return null;
  return html`<span class=${`want want-${ask}`} aria-hidden="true">${ask === "need" ? html`<${Signal} status="waiting" title="" />`
    : ask === "failed" ? html`<${Signal} status="failed" title="" />`
    : ask === "result" ? html`<svg class="tray" viewBox="0 0 12 12"><path d="M1 6.5v4h10v-4M6 1v6.5M3.5 5l2.5 2.5l2.5-2.5" /></svg>`
    : html`<span class="unread-dot"></span>`}</span>`;
}

const ASK_WORDS: [Ask, string, string][] = [["need", "needs you", "need you"], ["failed", "failed", "failed"], ["result", "has a background result waiting", "have a background result waiting"], ["unread", "unread", "unread"]];
// What a group of rows is doing and wants, in words, for an effort row's label: "2 working, 1 needs you, 1 unread".
const groupLabel = (working: number, asks: (Ask | undefined)[]) =>
  [working ? `${working} working` : "idle", ...ASK_WORDS.map(([k, one, many]) => [asks.filter((a) => a === k).length, one, many] as const).filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)].join(", ");

interface Todos { items: { title: string; status: string }[]; open: number; done: number; active?: number; blocked: number; now: string[]; next?: string }

/** What a session whose own turn is over still waits on, like "waiting on 2 sub-agents and 1 background command". */
const waitLabel = (s: Session): string => {
  const parts = [s.subagentsRunning && plural(s.subagentsRunning, "sub-agent"), s.waitingOnShells && plural(s.waitingOnShells.length, "background command")].filter(Boolean);
  return `waiting on ${parts.length ? parts.join(" and ") : "background work"}`;
};

const cloudRunning = (s: Session): number => s.cloud?.filter((c) => c.running).length ?? 0;
// Whether a session's left-hand light turns: it works, or a cloud task it started does.
const works = (s: Session): boolean => (doing(s) !== "idle" && doing(s) !== "parked") || cloudRunning(s) > 0;
const cloudLabel = (n: number): string => `Running in the cloud: ${n} task${n === 1 ? "" : "s"}`;

// Rows are divs so they can hold block layout; this gives them a button's keyboard behaviour.
const press = (onClick: (ev: MouseEvent | KeyboardEvent) => void) => ({
  role: "button", tabIndex: 0, onClick,
  onKeyDown: (ev: KeyboardEvent) => { if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); onClick(ev); } },
});

let titles: Record<string, string> = {};

function useMedia(query: string): boolean {
  const [hit, setHit] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const change = () => setHit(m.matches);
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, [query]);
  return hit;
}
// On a phone, what the header's list button needs: how to open the session list, and how many
// sessions wait on you. Set by App on each render, which also redraws the headers.
let phoneList = { open: () => {}, asking: 0 };
const todoTotal = (t: Todos) => t.done + t.open;
const todoCount = (t: Todos) => `${t.done} of ${todoTotal(t)} to-dos done${t.blocked ? `, ${t.blocked} blocked` : ""}`;
const TODO_WORD: Record<string, string> = { done: "Done", in_progress: "Now", blocked: "Blocked", pending: "To do" };

/** Every listed to-do in order, as stops on a line: done ones filled, the current ones lit, blocked ones red. */
function TodoSteps({ todos }: { todos: Todos }) {
  const listedDone = todos.items.filter((t) => t.status === "done").length;
  const hidden = [todos.done - listedDone && `${todos.done - listedDone} older done`, todos.open - (todos.items.length - listedDone) && `${todos.open - (todos.items.length - listedDone)} later open`].filter(Boolean).join(" and ");
  return html`
    <ol class="todo-steps">
      ${todos.items.map((t) => html`<li class=${`step ${t.status}`}>
        <span class="stop" aria-hidden="true"></span>
        <span class="step-text">${(t.status === "in_progress" || t.status === "blocked") && html`<span class="step-tag">${TODO_WORD[t.status]}</span>`}<span class="sr-only">${t.status === "done" || t.status === "pending" ? `${TODO_WORD[t.status]}: ` : ": "}</span>${t.title}</span>
      </li>`)}
    </ol>
    ${hidden && html`<div class="muted todo-more">${hidden} not shown</div>`}`;
}

/** The to-dos as a line of stations under the header, with how far along, what it's on now and what's next. Opens to the full list. */
function TodoTrack({ todos, why }: { todos: Todos; why?: string }) {
  const n = todos.items.length;
  const lastDone = todos.items.findLastIndex((t) => t.status === "done");
  const fill = n > 1 && lastDone >= 0 ? (lastDone / (n - 1)) * 100 : 0;
  return html`
    <details class="todo-track">
      <summary>
        <ol class="stations" aria-hidden="true" style=${`--fill:${fill}%`}>
          ${todos.items.map((t) => html`<li class=${`station ${t.status}`} title=${`${TODO_WORD[t.status] ?? t.status}: ${t.title}`}></li>`)}
        </ol>
        <span class="todo-lines">
          <span class="todo-count">${todos.done} of ${todoTotal(todos)} done${todos.blocked ? html` · <span class="todo-blocked">${todos.blocked} blocked</span>` : ""}${why && html` · <span title=${why}>column needs a wider window</span>`}</span>
          ${todos.now.length > 0 && html`<span class="todo-now">Now <b>${todos.now.join(" · ")}</b></span>`}
          ${todos.next && html`<span class="todo-next">Next <b>${todos.next}</b></span>`}
        </span>
      </summary>
      <${TodoSteps} todos=${todos} />
    </details>`;
}

/** The to-dos as a column beside the thread, every one readable at once. */
function TodoColumn({ todos }: { todos: Todos }) {
  return html`
    <aside class="todo-column" aria-labelledby="todo-column-title">
      <h2 id="todo-column-title">To-dos</h2>
      <div class="muted todo-sum">${todoCount(todos)}</div>
      <${TodoSteps} todos=${todos} />
    </aside>`;
}

/** How far along a session's to-dos are, as a small ring for its row in the session list: done, now and blocked arcs in the to-do list's colors, with the gap left for ones not started. */
function TodoRing({ todos }: { todos: Todos }) {
  const r = 5.5, c = 2 * Math.PI * r, total = Math.max(1, todoTotal(todos));
  let start = 0;
  const arcs = ([["done", todos.done], ["in_progress", todos.active ?? 0], ["blocked", todos.blocked]] as const).filter(([, n]) => n > 0).map(([status, n]) => {
    const len = (c * n) / total, at = start;
    start += len;
    return html`<circle class=${status} cx="8" cy="8" r=${r} stroke-dasharray=${`${len.toFixed(2)} ${c.toFixed(2)}`} stroke-dashoffset=${(-at).toFixed(2)} transform="rotate(-90 8 8)" />`;
  });
  return html`<svg class="todo-ring" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <circle cx="8" cy="8" r=${r} />
    ${arcs}
  </svg>`;
}

function ListButton() {
  const phone = useMedia("(max-width: 600px)");
  if (!phone) return null;
  const { open, asking } = phoneList;
  return html`<button class="ghost list-button" aria-label=${`Sessions${asking ? `, ${asking} need${asking === 1 ? "s" : ""} you` : ""}`} onClick=${open}>
    <svg aria-hidden="true" viewBox="0 0 16 16" width="20" height="20"><path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
    ${asking > 0 && html`<span class="list-ask" aria-hidden="true">${asking}</span>`}
  </button>`;
}
// The add-ons, set by App on each render, so a session's canvas menu can show which of its pages are pinned.
let pinned: AddOn[] = [];
// Shows the session or effort a clicked link names, if Switchyard has it; set by App.
let followLink: (to: { sessionId: string } | { effortId: string }) => boolean = () => false;
// Opens a sub-agent's own thread; set by App so rows anywhere can link to it.
let openAgent: (sessionId: string, agentId: string) => void = () => {};
// Brings one of the shown session's canvases to the front, reopening it if it was closed.
let focusCanvas: (sessionId: string, instanceId: string) => void = () => {};
const sessionTitle = (id?: string) => (id && titles[id]) || `session ${id?.slice(0, 8) ?? "?"}`;

/** One of Switchyard's own canvases, which the broker addresses on loopback, moved to this page's own address. */
function sameOrigin(url: string): string {
  const u = URL.parse(url);
  const ours = u && (u.hostname === "127.0.0.1" || u.hostname === "localhost") && /^\/ui\/(page|choices)\.html$/.test(u.pathname);
  return ours ? `${u.pathname}${u.search}${u.hash}` : url;
}

function shortLink(url: string): string {
  const m = url.match(/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/);
  return m ? `${m[2]}#${m[4]}` : url.replace(/^https?:\/\//, "").slice(0, 30);
}

// ---- app ----
function App() {
  const [efforts, setEfforts] = useState<Effort[]>([]);
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [external, setExternal] = useState<External[]>([]);
  const [windows, setWindows] = useState<WindowRec[]>([]);
  const [resources, setResources] = useState<Resources | null>(null);
  const [openWindows, setOpenWindows] = useState<string[]>([]);
  // Sidebar layout for this window. It follows the window's width until you fold or unfold it
  // yourself; then your choice sticks until the window crosses the size threshold.
  const LAYOUT_KEY = `${PREFS_KEY}:layout`;
  const [layout, setLayout] = useState<{ rail?: "slim" | "wide" }>(() => JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}"));
  const narrow = useMedia("(max-width: 760px)");
  // A phone has no room for the sidebar beside the conversation, so it stays folded and opens over
  // the whole screen as the list of sessions.
  const phone = useMedia("(max-width: 600px)");
  const slim = phone || layout.rail === "slim" || (layout.rail !== "wide" && narrow);
  const setLayoutPart = (part: Partial<typeof layout>) => setLayout((cur) => { const next = { ...cur, ...part }; localStorage.setItem(LAYOUT_KEY, JSON.stringify(next)); return next; });
  const toggleRail = () => (phone ? setPeek((open) => !open) : setLayoutPart({ rail: slim ? "wide" : "slim" }));
  // With the list folded, picking a tab opens its list over the conversation until you pick
  // something in it, click elsewhere or press Escape.
  const [peek, setPeek] = useState(false);
  const railCell = useRef<HTMLDivElement>(null);
  const unpeek = () => setPeek(false);
  useEffect(() => { if (!slim) setPeek(false); }, [slim]);
  // Which icon in the bar is lit, and so what the list beside it shows.
  const TAB_KEY = `${PREFS_KEY}:tab`;
  const [tab, setTabRaw] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) as Tab | null) ?? "efforts");
  const setTab = (t: Tab) => { localStorage.setItem(TAB_KEY, t); setTabRaw(t); };
  phoneList = { open: () => { if (!hasList(tab)) setTab("efforts"); setPeek(true); }, asking: Object.values(sessions).filter((s) => s.pending > 0 && !s.closedAt).length };
  // On a phone the list is a screen of its own, so the system Back gesture closes it rather than
  // leaving Switchyard. Closing it any other way drops the history entry it added.
  useEffect(() => {
    if (!phone || !peek) return;
    history.pushState({ switchyardList: true }, "");
    const back = () => setPeek(false);
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      if (history.state?.switchyardList) history.back();
    };
  }, [phone, peek]);
  useEffect(() => {
    if (!peek) return;
    const outside = (e: MouseEvent) => { if (!railCell.current?.contains(e.target as Node)) setPeek(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[aria-modal=true]")) setPeek(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [peek]);
  // Opens the effort's new-session page with the cursor already in its message box.
  const newSession = () => {
    setSessionId(undefined);
    setTimeout(() => document.querySelector<HTMLTextAreaElement>(".main .composer textarea")?.focus(), 50);
  };
  // Crossing the width threshold hands the sidebar back to the automatic layout, so a choice made
  // in a wide window can't squeeze the thread when the window gets small.
  const wasNarrow = useRef(narrow);
  useEffect(() => {
    if (wasNarrow.current !== narrow && layout.rail) setLayoutPart({ rail: undefined });
    wasNarrow.current = narrow;
  }, [narrow]);
  // What each shortcut does, rebuilt every render so the window's one key listener sees current state.
  const act = useRef<(id: ShortcutId, e: KeyboardEvent) => void>(() => {});
  const [restart, setRestart] = useState<{ reason: string; waitingFor: string[] } | undefined>(undefined);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [servers, setServers] = useState<LocalServer[]>([]);
  const [brokerSettings, setBrokerSettings] = useState<BrokerSettings>({ keepAwake: true, checkBack: true, quietHours: { on: true, start: "17:30", end: "08:30", weekends: true } });
  const [quietNow, setQuietNow] = useState(false);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [addons, setAddons] = useState<AddOn[]>([]);
  const [secretRequests, setSecretRequests] = useState<SecretRequest[]>([]);
  pinned = addons;
  // The UI this page loaded with. When the broker reports newer files, the page reloads itself once
  // you've been in another window for a few seconds, unless that would lose something (keep.ts).
  // Until then the sidebar's status chip offers the reload.
  const loadedUi = useRef<string | undefined>(undefined);
  const [stale, setStale] = useState<string | false>(false);
  // Commits since the version this browser last looked at in What's new, newest first.
  const [news, setNews] = useState<{ head: string; changes: Change[] } | null>(null);
  const checkNews = () => {
    const seen = localStorage.getItem(SEEN_VERSION_KEY);
    api("GET", `changes${seen ? `?since=${seen}` : ""}`).then((r) => setNews(r.changes.length ? r : null), () => {});
  };
  const seeUi = (v?: string) => {
    if (!v) return;
    loadedUi.current ??= v;
    if (v !== loadedUi.current) setStale(v);
  };
  const [metrics, setMetrics] = useState<Metrics>({ byEffort: {}, bySession: {} });
  // Bumped per effort when its decisions change, so its home fetches them again.
  const [decisionRevs, setDecisionRevs] = useState<Record<string, number>>({});
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [connection, setConnection] = useState(0);
  // A reconnect may be a broker restarted onto new code, and an update banner means new files.
  useEffect(() => { if (connection) checkNews(); }, [connection, stale]);
  const [connected, setConnected] = useState(false);
  const online = useRef(false);
  online.current = connected;
  useEffect(() => {
    if (!stale) return;
    let awaySince = 0;
    const t = setInterval(() => {
      if (!document.hidden && document.hasFocus()) { awaySince = 0; return; }
      awaySince ||= Date.now();
      if (Date.now() - awaySince < AWAY_BEFORE_RELOAD_MS || !online.current || wouldLose()) return;
      // The broker restarts with some updates, and a reload that lands mid-restart shows Edge's error page.
      fetch("/", { method: "HEAD", cache: "no-store" }).then((r) => { if (r.ok && !wouldLose()) location.reload(); }, () => {});
      awaySince = Date.now();
    }, 1000);
    return () => clearInterval(t);
  }, [stale]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 15_000); return () => clearTimeout(t); }, [note]);
  const [finder, setFinder] = useState(false);
  const [help, setHelp] = useState(false);
  // The Shell panel, open or not in this window tab; the shell itself runs on whether it's shown or not.
  const [shell, setShellRaw] = useState(() => sessionStorage.getItem("switchyard:shell-open") === "1");
  const setShell = (open: boolean) => { sessionStorage.setItem("switchyard:shell-open", open ? "1" : "0"); setShellRaw(open); };
  const touch = useMedia("(pointer: coarse)");
  // Counts ⌘⇧N presses, so each one opens the sidebar's New effort box.
  const [addEffort, setAddEffort] = useState(0);
  const saved = POP_FRESH && POP && "addonId" in POP ? { effortId: ADDON + POP.addonId } : JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
  const [effortId, setEffortId] = useState<string | undefined>(saved.effortId);
  const [sessionId, setSessionIdRaw] = useState<string | undefined>(saved.sessionId);
  // A link this window was opened on is followed once the first snapshot says what's there.
  const link = useRef(LINK);
  useEffect(() => {
    const l = link.current;
    if (!l || !connection) return;
    link.current = undefined;
    history.replaceState(null, "", `/?window=${encodeURIComponent(WINDOW)}`);
    if ("effortId" in l) return efforts.some((e) => e.id === l.effortId) ? go(l.effortId, undefined) : setError(`That link is to an effort Switchyard doesn't have (${l.effortId}).`);
    const s = sessions[l.sessionId], x = external.find((e) => e.id === l.sessionId);
    if (s) go(s.effortId, s.id);
    else if (x) go(x.effortId ?? TERMINAL, x.id);
    else setError(`That link is to a session Switchyard doesn't have (${l.sessionId}).`);
  }, [connection]);
  // A sub-agent of the shown session, when you've opened its thread.
  const [agentId, setAgentId] = useState<string | undefined>(undefined);
  const setSessionId = (id: string | undefined) => { setSessionIdRaw(id); setAgentId(undefined); };
  openAgent = (sid, aid) => { setSessionIdRaw(sid); setAgentId(aid); };
  const sel = useRef({ effortId, sessionId, efforts, windows, openWindows });
  sel.current = { effortId, sessionId, efforts, windows, openWindows };

  useEffect(() => localStorage.setItem(PREFS_KEY, JSON.stringify({ effortId, sessionId })), [effortId, sessionId]);
  // The session last open in each effort, so switching back to an effort returns to it. The effort's
  // home (new session) counts too, so a deliberate visit there is also remembered.
  const LAST_KEY = `${PREFS_KEY}:last`;
  useEffect(() => {
    if (!effortId) return;
    const last = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}");
    last[effortId] = sessionId ?? null;
    localStorage.setItem(LAST_KEY, JSON.stringify(last));
  }, [effortId, sessionId]);
  // The session last open in each effort, home visits aside, which its list never folds away.
  const OPENED_KEY = `${PREFS_KEY}:opened`;
  useEffect(() => {
    if (!effortId || !sessionId) return;
    const opened = JSON.parse(localStorage.getItem(OPENED_KEY) ?? "{}");
    opened[effortId] = sessionId;
    localStorage.setItem(OPENED_KEY, JSON.stringify(opened));
  }, [effortId, sessionId]);
  // This window's current session and the one before it, for ⌘'. Kept per window tab so a reload keeps them.
  const recent = useRef<{ now?: string; before?: string }>(JSON.parse(sessionStorage.getItem("switchyard:recent-sessions") ?? "{}"));
  useEffect(() => {
    recent.current = sawSession(recent.current, sessionId);
    sessionStorage.setItem("switchyard:recent-sessions", JSON.stringify(recent.current));
  }, [sessionId]);
  const lastOpened = (eid: string): string | undefined => JSON.parse(localStorage.getItem(OPENED_KEY) ?? "{}")[eid] ?? undefined;
  // An effort with a lead opens on it: the conversation you type to there.
  const leadIn = (eid: string): string | undefined => {
    const id = efforts.find((e) => e.id === eid)?.leadId;
    return id && sessions[id] && !sessions[id].closedAt ? id : undefined;
  };
  const lastIn = (eid: string | undefined): string | undefined => {
    if (!eid) return undefined;
    const id = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}")[eid];
    if (!id) return undefined;
    const still = eid === TERMINAL ? external.some((x) => x.id === id) : sessions[id]?.effortId === eid;
    return still ? id : undefined;
  };

  useEffect(() => {
    const seen = () => api("POST", `windows/${encodeURIComponent(WINDOW)}/seen`).catch(() => {});
    if (!AWAY) seen();
    if (!AWAY) window.addEventListener("focus", seen);
    // Tells the broker where AeroSpace has this window, for Sketchybar and for focusing it later.
    // The wait lets aerospace catch up when something else focused the window, like a notification.
    const here = () => setTimeout(() => {
      if (document.hasFocus()) api("POST", `windows/${encodeURIComponent(WINDOW)}/here`).catch(() => {});
    }, 500);
    if (!AWAY) { window.addEventListener("focus", here); here(); }
    document.title = AWAY ? "Switchyard" : `Switchyard · ${WINDOW}`;
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFinder(false);
      const at = document.activeElement as HTMLElement | null;
      const id = shortcutFor(e, !!at && (at.matches("input, textarea, select") || at.isContentEditable));
      // The composer stops its own agent.
      if (!id || id === "stop") return;
      e.preventDefault();
      act.current(id, e);
    };
    window.addEventListener("keydown", keys);
    // Switchyard's own canvases pass ⌘R up, since a keypress inside a canvas never reaches this page.
    const fromCanvas = (e: MessageEvent) => { if (e.origin === location.origin && e.data?.type === "switchyard:reload") location.reload(); };
    window.addEventListener("message", fromCanvas);

    const stopEvents = liveEvents(AWAY ? "/api/events" : `/api/events?window=${encodeURIComponent(WINDOW)}`, { open: () => setConnected(true), close: () => setConnected(false), message: (m) => {
      switch (m.type) {
        case "snapshot":
          setConnection((n) => n + 1);
          setEfforts(m.efforts);
          setSessions(Object.fromEntries(m.sessions.map((s: Session) => [s.id, s])));
          setExternal(m.external ?? []);
          setWindows(m.windows);
          setResources(m.resources);
          setMetrics(m.metrics ?? { byEffort: {}, bySession: {} });
          setRestart(m.restart);
          setNotices(m.notices ?? []);
          setServers(m.servers ?? []);
          setAutomations(m.automations ?? []);
          setAddons(m.addons ?? []);
          setSecretRequests(m.secretRequests ?? []);
          setOpenWindows(m.openWindows ?? []);
          if (m.settings) setBrokerSettings(m.settings);
          setQuietNow(!!m.quietHours);
          seeUi(m.ui);
          break;
        case "ui":
          seeUi(m.version);
          break;
        case "windows-open":
          setOpenWindows(m.open);
          break;
        case "windows":
          setWindows(m.windows);
          break;
        case "restart":
          setRestart({ reason: m.reason, waitingFor: m.waitingFor });
          break;
        case "notices":
          setNotices(m.notices);
          break;
        case "servers":
          setServers(m.servers);
          break;
        case "settings":
          setBrokerSettings(m.settings);
          break;
        case "quiet-hours":
          setQuietNow(m.quiet);
          break;
        case "show":
          if (AWAY || m.window !== WINDOW) break;
          go(m.effortId ?? TERMINAL, m.sessionId);
          window.focus();
          break;
        case "handover":
          // A session that handed its work to another (an effort's lead) closed; the window follows the work.
          if (sel.current.sessionId === m.from) go(m.effortId, m.to);
          break;
        case "automations":
          setAutomations(m.automations);
          break;
        case "addons":
          setAddons(m.addons);
          break;
        case "secret-requests":
          setSecretRequests(m.open);
          break;
        case "session":
          if (m.session) setSessions((prev) => ({ ...prev, [m.session.id]: m.session }));
          break;
        case "external":
          setExternal(m.sessions);
          break;
        case "metrics":
          setMetrics({ byEffort: m.byEffort, bySession: m.bySession });
          break;
        case "decisions":
          setDecisionRevs((prev) => ({ ...prev, [m.effortId]: (prev[m.effortId] ?? 0) + 1 }));
          break;
        case "effort":
          setEfforts((prev) => {
            const rest = prev.filter((e) => e.id !== m.effort.id);
            return m.effort.archivedAt ? rest : [...rest, m.effort].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          });
          break;
        case "resources":
          setResources(m.resources);
          break;
        case "items":
          held.current[m.sessionId]?.items.push(m.items);
          setDetails((prev) => {
            const d = prev[m.sessionId];
            return d ? { ...prev, [m.sessionId]: { ...d, items: mergeItems(d.items, m.items) } } : prev;
          });
          break;
        case "pending":
          if (held.current[m.sessionId]) held.current[m.sessionId].pending = m.pending;
          setDetails((prev) => (prev[m.sessionId] ? { ...prev, [m.sessionId]: { ...prev[m.sessionId], pending: m.pending } } : prev));
          break;
        case "reset":
          // The thread was rewritten. A window showing it fetches it again; the others drop their copy
          // and fetch it if it's opened, so a reset doesn't load the thread back into the broker.
          if (sel.current.sessionId === m.sessionId) { load(m.sessionId, `sessions/${m.sessionId}/items`).catch(() => {}); break; }
          delete fetchedOn.current[m.sessionId];
          delete held.current[m.sessionId];
          setDetails((prev) => {
            if (!prev[m.sessionId]) return prev;
            const next = { ...prev };
            delete next[m.sessionId];
            return next;
          });
          break;
        case "attention":
          notify(m);
          break;
      }
    } });
    return () => { stopEvents(); window.removeEventListener("keydown", keys); window.removeEventListener("message", fromCanvas); window.removeEventListener("focus", here); };
  }, []);

  // One window notifies, so several open windows don't all ping: the one that owns the session
  // (owningWindow in links.ts). A closed window can't show
  // a notification, so it never counts. The Mac's windows do the notifying, not a page from afar.
  function notify(m: Session & { kind: string; text?: string; silent?: boolean }) {
    if (AWAY) return;
    const { efforts, windows, openWindows, sessionId } = sel.current;
    const effort = efforts.find((e) => e.id === m.effortId);
    const owner = owningWindow(m.kind === "summary" ? {} : { sessionId: m.id, effortId: m.effortId, topic: m.topic, startedIn: m.startedIn }, openWindows, windows);
    if (owner.open && owner.window !== WINDOW) return;
    if (m.kind !== "summary" && !document.hidden && sessionId === m.id) return;
    if (Notification.permission !== "granted" || localStorage.getItem(MUTE_KEY)) return;
    // Quiet hours just ended, and this one stands for every session that needs you.
    if (m.kind === "summary") {
      const n = new Notification(`Switchyard: ${m.title}`, { body: m.text, tag: "quiet-hours", icon: "/ui/icon.svg" });
      n.onclick = () => { window.focus(); api("POST", `windows/${encodeURIComponent(WINDOW)}/focus`).catch(() => {}); };
      return;
    }
    const verb = m.kind === "waiting" ? "needs you" : m.kind === "failed" ? "failed" : m.kind === "result" ? "has a background result waiting" : "finished";
    const n = new Notification(`${effort?.name ?? "Switchyard"}: ${verb}`, { body: m.text ? `${m.title}\n${m.text}` : m.title, tag: m.id, icon: "/ui/icon.svg", silent: !!m.silent });
    n.onclick = () => {
      window.focus();
      go(m.effortId, m.id);
      api("POST", `windows/${encodeURIComponent(WINDOW)}/focus`).catch(() => {});
    };
  }

  const go = (eid: string | undefined, sid?: string) => { setEffortId(eid); setSessionId(sid); setFinder(false); };
  followLink = (to) => {
    if ("effortId" in to) return efforts.some((e) => e.id === to.effortId) && (go(to.effortId), true);
    const s = sessions[to.sessionId] ?? external.find((e) => e.id === to.sessionId);
    if (!s) return false;
    go(s.effortId ?? TERMINAL, s.id);
    return true;
  };
  titles = Object.fromEntries([...Object.values(sessions), ...external].map((s) => [s.id, s.title]));
  // Closed sessions leave the lists but stay in the finder.
  const everything = Object.values(sessions);
  // A row leaves the list the moment its × is clicked, so a second click can't land on the row that
  // moves up into its place while the broker is still closing it.
  const [closing, setClosing] = useState<Set<string>>(new Set());
  const all = everything.filter((s) => !s.closedAt && !closing.has(s.id));
  act.current = (id, e) => {
    switch (id) {
      // ⌘R reloads here too, not only through Edge's menu, which can stop answering in a window
      // that has been open across an Edge update.
      case "reload": location.reload(); return;
      case "finder": setHelp(false); setFinder((f) => !f); return;
      case "rail": toggleRail(); return;
      case "help": setFinder(false); setHelp((h) => !h); return;
      case "shell": setShell(!shell); return;
    }
    // A dialog like Settings keeps the rest from changing what's behind it.
    if (document.querySelector("[aria-modal=true]:not(.finder, .shortcuts)")) return;
    setHelp(false);
    if (peek) unpeek();
    const efforts_ = nestUnder(railOrder(efforts.filter((x) => x.id !== RUNS)));
    const openEffort = (x?: Effort) => { if (x) go(x.id, x.id === effortId ? undefined : leadIn(x.id) ?? lastIn(x.id)); };
    switch (id) {
      case "need": case "unread": {
        const s = nextOf(all, id === "need" ? (x) => want(x) === "need" || want(x) === "failed" : (x) => want(x) === "new", shown?.id);
        if (s) go(s.effortId, s.id);
        return;
      }
      case "last-session": {
        const id = recent.current.before, s = id ? sessions[id] : undefined, x = external.find((e) => e.id === id);
        if (s) go(s.effortId, s.id);
        else if (x) go(x.effortId ?? TERMINAL, x.id);
        return;
      }
      case "next-session": case "prev-session": {
        // The order you see, sub-sessions, sub-agents and terminals included.
        const rows = [...document.querySelectorAll<HTMLElement>(".rail .tree .sess[role=button]:not(.ended-toggle)")];
        rows[stepIn(rows.length, rows.findIndex((r) => r.classList.contains("sel")), id === "next-session" ? 1 : -1)]?.click();
        return;
      }
      case "next-effort": case "prev-effort":
        openEffort(efforts_[stepIn(efforts_.length, efforts_.findIndex((x) => x.id === effortId), id === "next-effort" ? 1 : -1)]);
        return;
      case "effort": openEffort(efforts_[effortIndex(e.code)]); return;
      // App windows let a page take ⌘N and ⌘⇧N; a normal browser tab keeps them for new windows.
      // The same as the New session button, wherever you are: it starts in Scratch and files itself.
      case "new-session":
        if (peek) unpeek();
        setTab("efforts");
        go("scratch");
        newSession();
        return;
      case "new-effort": setFinder(false); setTab("efforts"); setAddEffort((n) => n + 1); return;
      case "composer": setFinder(false); document.querySelector<HTMLTextAreaElement>(".main .composer textarea")?.focus(); return;
    }
  };
  const unhide = (id: string) => setClosing((p) => { const n = new Set(p); n.delete(id); return n; });
  useEffect(() => { for (const id of closing) if (!sessions[id] || sessions[id].closedAt) unhide(id); }, [sessions, closing]);
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null);
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 10_000); return () => clearTimeout(t); }, [undo]);
  // The row below moves up under the pointer, so the second click of a double-click is ignored.
  const lastClose = useRef(0);
  const closeSession = (id: string) => {
    if (Date.now() - lastClose.current < 600) return;
    lastClose.current = Date.now();
    setClosing((p) => new Set(p).add(id));
    // Reopening a cloud session can't bring back its deleted sandbox, so it gets no undo.
    const s = sessions[id];
    setUndo(s && !s.remote ? { id, title: s.title } : null);
    run(api("PATCH", `sessions/${id}`, { closed: true })).then((ok) => {
      if (ok) return;
      unhide(id);
      setUndo((u) => (u?.id === id ? null : u));
    });
  };
  const unfiled = external.filter((x) => !x.effortId);
  const inAutomations = effortId === AUTOMATIONS;
  const inExtensions = effortId === EXTENSIONS;
  const addonId = effortId?.startsWith(ADDON) ? effortId.slice(ADDON.length) : undefined;
  const addon = addons.find((a) => a.id === addonId);
  // Which revision of each add-on's page this window last showed, so one that changed since gets a dot.
  const SEEN_ADDONS_KEY = `${PREFS_KEY}:addons-seen`;
  const [addonsSeen, setAddonsSeen] = useState<Record<string, number>>(() => JSON.parse(localStorage.getItem(SEEN_ADDONS_KEY) ?? "{}"));
  useEffect(() => {
    if (!addon?.rev || addonsSeen[addon.id] === addon.rev) return;
    const next = { ...addonsSeen, [addon.id]: addon.rev };
    localStorage.setItem(SEEN_ADDONS_KEY, JSON.stringify(next));
    setAddonsSeen(next);
  }, [addon?.id, addon?.rev]);
  const effort = effortId === TERMINAL || inAutomations || inExtensions || addonId !== undefined ? undefined : efforts.find((e) => e.id === effortId) ?? efforts[0];
  const inTerminal = effortId === TERMINAL;
  // The lit tab follows you to wherever you go, except Waiting on you, which stays lit while you
  // work through its questions.
  const places = { terminal: TERMINAL, automations: AUTOMATIONS, runs: RUNS, extensions: EXTENSIONS, addon: ADDON };
  useEffect(() => { if (tab !== "inbox") setTab(tabFor(effortId, places)); }, [effortId]);
  const lastEffort = useRef<string | undefined>(undefined);
  if (effort) lastEffort.current = effort.id;
  // Where you were under Efforts before Waiting on you, since answering there moves you to other
  // sessions. Pressing Efforts takes you back to it, and to whatever you were typing.
  const beforeInbox = useRef<{ effortId?: string; sessionId?: string } | undefined>(undefined);
  const pickTab = (t: Tab) => {
    if (t === tab && hasList(t) && (!slim || peek)) {
      if (peek) unpeek(); else toggleRail();
      return;
    }
    if (t === "inbox" && tab === "efforts") beforeInbox.current = { effortId, sessionId };
    const back = t === "efforts" && tab === "inbox" ? beforeInbox.current : undefined;
    beforeInbox.current = t === "inbox" ? beforeInbox.current : undefined;
    setTab(t);
    if (t === "automations" && effortId !== AUTOMATIONS && effortId !== RUNS) go(AUTOMATIONS);
    if (t === "extensions") go(EXTENSIONS);
    if (t.startsWith("addon:")) go(ADDON + t.slice("addon:".length));
    const oldest = t === "inbox" && tab !== "inbox" ? inboxOpens(all, sessionId) : undefined;
    if (oldest) go(oldest.effortId, oldest.id);
    const was = back?.sessionId ? sessions[back.sessionId] : undefined;
    if (was && !was.closedAt) {
      if (was.id !== sessionId) go(was.effortId, was.id);
    } else if (back?.effortId && efforts.some((e) => e.id === back.effortId) && (back.effortId !== effortId || sessionId)) {
      go(back.effortId);
    } else if (t === "efforts" && tabFor(effortId, places) !== "efforts") {
      const to = lastEffort.current ?? efforts[0]?.id;
      go(to, lastIn(to));
    }
    if (slim && hasList(t)) setPeek(true); else if (peek && !hasList(t)) unpeek();
  };
  const ext = external.find((x) => x.id === sessionId);
  const session = sessionId ? sessions[sessionId] : undefined;
  const shown = session && effort && session.effortId === effort.id ? session : undefined;
  const wasClosed = useRef<{ id?: string; closed?: string }>({});
  useEffect(() => {
    const prev = wasClosed.current;
    if (session?.closedAt && prev.id === session.id && !prev.closed) setSessionId(undefined);
    wasClosed.current = { id: session?.id, closed: session?.closedAt };
  }, [session?.id, session?.closedAt]);
  // A session on screen in a window you can see is marked seen: its unread mark clears, and the
  // broker notes when, so the sidebar keeps it listed for a day.
  useEffect(() => {
    if (!shown) return;
    const id = shown.id;
    const mark = () => { if (!document.hidden) api("POST", `sessions/${id}/seen`).catch(() => {}); };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [shown?.id, shown?.unread]);
  const shownExt = ext && (inTerminal ? !ext.effortId : ext.effortId === effort?.id) ? ext : undefined;
  // Resolves to whether it worked, so a composer can keep a message that failed to send.
  const run = (p: Promise<unknown>): Promise<boolean> => p.then(() => true, (e) => { setError(e.message); return false; });

  const detailFor = (id: string) => details[id];
  // A new connection may be a restarted broker, which knows nothing of a parked session (its
  // canvases included) until asked, so the shown thread is fetched again on each one.
  const fetchedOn = useRef<Record<string, number>>({});
  const latestRev = useRef<Record<string, string | undefined>>({});
  // Live events for a thread being fetched are held, then replayed over what the fetch returns, so
  // a fetch that started before them can't undo them. Each event carries the whole of each row it
  // changed, so replaying them in order ends at the latest state whether or not the fetch had them.
  const held = useRef<Record<string, { items: Item[][]; pending?: Pending[] }>>({});
  const load = (key: string, path: string): Promise<(Detail & { rev?: string }) | undefined> => {
    const mine: { items: Item[][]; pending?: Pending[] } = { items: [] };
    held.current[key] = mine;
    const current = () => held.current[key] === mine;
    return api("GET", path).then((d) => {
      if (!current()) return undefined;
      delete held.current[key];
      setDetails((prev) => ({ ...prev, [key]: { ...d, items: mine.items.reduce((items, changes) => mergeItems(items, changes), d.items), pending: mine.pending ?? d.pending } }));
      return d;
    }, (e) => {
      if (current()) delete held.current[key];
      throw e;
    });
  };
  useEffect(() => {
    const id = shown?.id ?? shownExt?.id;
    if (!id || (details[id] && !details[id].readOnly && fetchedOn.current[id] === connection)) return;
    fetchedOn.current[id] = connection;
    load(id, `sessions/${id}/items`).then((d) => { if (d) latestRev.current[id] = d.rev; }, (e) => setError(e.message));
    if (!shownExt) return;
    // The broker answers `same` while the session's log hasn't changed, so an idle terminal session
    // costs neither a transfer nor a redraw.
    const poll = () => {
      const rev = latestRev.current[id];
      api("GET", `sessions/${id}/items${rev ? `?since=${encodeURIComponent(rev)}` : ""}`).then((d) => {
        if (d.same) return;
        latestRev.current[id] = d.rev;
        setDetails((prev) => ({ ...prev, [id]: d }));
      }, () => {});
    };
    const t = setInterval(poll, 5000);
    return () => clearInterval(t);
  }, [shown?.id, shownExt?.id, connection]);
  const agentKey = shown && agentId ? `${shown.id}/${agentId}` : undefined;
  // Threads not shown for a while are let go, and fetched again if you come back to them.
  const shownOrder = useRef<string[]>([]);
  useEffect(() => {
    const forget: string[] = [];
    for (const key of [shown?.id ?? shownExt?.id, agentKey]) {
      if (!key) continue;
      const seen = lastShown(shownOrder.current, key, KEEP_THREADS);
      shownOrder.current = seen.order;
      forget.push(...seen.forget);
    }
    if (!forget.length) return;
    for (const k of forget) { delete fetchedOn.current[k]; delete latestRev.current[k]; delete held.current[k]; }
    setDetails((prev) => {
      const next = { ...prev };
      for (const k of forget) delete next[k];
      return next;
    });
  }, [shown?.id ?? shownExt?.id, agentKey]);
  useEffect(() => {
    if (!agentKey) return;
    load(agentKey, `sessions/${shown!.id}/agent?agentId=${encodeURIComponent(agentId!)}`).catch((e) => setError(e.message));
  }, [agentKey, connection]);

  return html`
    <div class=${`app ${slim || !hasList(tab) ? "slim" : ""} ${shell ? "with-shell" : ""}`}>
      <div class=${`col rail-cell ${peek ? "open" : ""}`} ref=${railCell}>
        <${EffortRail}
          efforts=${efforts} sessions=${all} external=${external} unfiled=${unfiled} selected=${inTerminal ? TERMINAL : inAutomations ? AUTOMATIONS : inExtensions ? EXTENSIONS : effort?.id} metrics=${metrics} automations=${automations}
          onSelect=${(id: string) => {
            // On a phone, switching to another effort keeps the list open on its sessions.
            const listsSessions = phone && id !== effortId && id !== EXTENSIONS && id !== AUTOMATIONS;
            if (peek && !listsSessions) unpeek();
            go(id, id === effortId ? undefined : leadIn(id) ?? lastIn(id));
          }}
          onCreate=${(input: string, start: boolean) => {
            if (peek) unpeek();
            const urls = input.split(/\s+/).filter(isUrl);
            run(api("POST", "efforts", urls.length ? { urls, start } : { name: input })
              .then((r: { effort: Effort; session?: Session }) => { setEfforts((p) => p.some((e) => e.id === r.effort.id) ? p : [...p, r.effort]); go(r.effort.id, r.session?.id); }));
          }}
          resources=${resources} connected=${connected} restart=${restart} notices=${notices} servers=${servers} news=${news} onNewsSeen=${(head: string) => { localStorage.setItem(SEEN_VERSION_KEY, head); setNews(null); }} brokerSettings=${brokerSettings} quietNow=${quietNow} run=${run} stale=${stale}
          addons=${addons} addonsSeen=${addonsSeen} tab=${tab} onTab=${pickTab} listShown=${hasList(tab) && (!slim || peek)} peeking=${peek} phone=${phone} onToggleRail=${toggleRail} onPeek=${() => setPeek(true)} onFind=${() => setFinder(true)} onHelp=${() => setHelp(true)} shellOpen=${shell} onShell=${() => { if (peek) unpeek(); setShell(!shell); }} addEffort=${addEffort}
          shownId=${shown?.id ?? shownExt?.id} shownAgent=${agentId} details=${details} lastOpened=${lastOpened}
          onPickSession=${(eid: string, id: string, agent?: string) => { if (peek) unpeek(); setEffortId(eid); setSessionIdRaw(id); setAgentId(agent); setFinder(false); }} onNew=${(id: string) => { if (peek) unpeek(); if (id !== effort?.id) go(id); newSession(); }}
          onClose=${closeSession}
        />
      </div>
      <main class="main">
        ${error && html`<div class="error" role="alert" ...${press(() => setError(null))}>${error} <span class="muted">(click to dismiss)</span></div>`}
        ${undo && html`<div class="note" role="status">Closed “${undo.title}”. <button class="ghost small" onClick=${() => { setUndo(null); run(api("PATCH", `sessions/${undo.id}`, { closed: false })); }}>Undo</button></div>`}
        <div class="note" role="status" hidden=${!note}>${note}${note && html` <button class="ghost small" aria-label="Dismiss" onClick=${() => setNote(null)}>×</button>`}</div>
        ${shown && agentId
          ? html`<${AgentView} key=${agentKey} session=${shown} agentId=${agentId} detail=${details[agentKey!]} parent=${details[shown.id]} onBack=${() => setAgentId(undefined)} />`
          : shown
          ? html`<${SessionView} key=${shown.id} session=${shown} detail=${detailFor(shown.id)} efforts=${efforts} run=${run} onClose=${closeSession} onOpen=${(s: Session) => { setSessions((prev) => ({ ...prev, [s.id]: s })); go(s.effortId, s.id); }} />`
          : shownExt
            ? html`<${ExternalView} key=${shownExt.id} ext=${shownExt} detail=${detailFor(shownExt.id)} efforts=${efforts} run=${run} onAdopted=${(s: Session) => go(s.effortId, s.id)} />`
            : inExtensions
              ? html`<${ExtensionsPage} run=${run} onOpen=${(eid: string, sid: string) => go(eid, sid)} />`
            : inAutomations
              ? html`<${AutomationsPage} automations=${automations} sessions=${sessions} run=${run} onOpen=${(eid: string, sid: string) => go(eid, sid)} />`
            : addonId !== undefined
              ? html`<${AddOnView} key=${addonId} addon=${addon} owner=${addon?.sessionId ? sessions[addon.sessionId] : undefined} run=${run} onOpen=${(s: Session) => go(s.effortId, s.id)} onUnpinned=${() => pickTab("efforts")} onAutomations=${() => go(AUTOMATIONS)} />`
            : effort && !inTerminal
              ? html`<${EffortHome} key=${effort.id} effort=${effort} decisionsRev=${decisionRevs[effort.id] ?? 0} tally=${metrics.byEffort[effort.id]} sessions=${all.filter((s) => s.effortId === effort.id)} topics=${everything.filter((s) => s.effortId === effort.id)} run=${run} onNote=${setNote} onCreated=${(id: string) => setSessionId(id)} />`
              : html`<div class="empty-main muted">Pick a session to read it.</div>`}
      </main>
      ${shell && html`<${ShellPane} sessionId=${shown?.id} effortId=${effort?.id} phone=${phone} touch=${touch} onClose=${() => setShell(false)} />`}
      <${ImageViewer} />
      ${secretRequests.length > 0 && !ON_MAC && html`<div class="secret-cards">${secretRequests.map((r) => html`<${SecretCard} key=${r.id} request=${r} />`)}</div>`}
      <${FileViewer} />
      <${Dialogs} onNote=${setNote} />
      ${finder && html`<${Finder} efforts=${efforts} sessions=${everything} external=${external} onPick=${go} onClose=${() => setFinder(false)} />`}
      ${help && html`<${Shortcuts} onClose=${() => setHelp(false)} />`}
    </div>
  `;
}

// The sidebar: an icon bar of places, each with a badge for what wants you there, and beside it a
// list for the lit one. Efforts lists one row per effort, with only the effort you're in listing
// its sessions.
function EffortRail({ efforts, sessions, external, unfiled, selected, metrics, automations, addons, addonsSeen, onSelect, onCreate, resources, connected, restart, notices, servers, news, onNewsSeen, brokerSettings, quietNow, run, stale, tab, onTab, listShown, peeking, phone, onToggleRail, onPeek, onFind, onHelp, shellOpen, onShell, addEffort, shownId, shownAgent, details, lastOpened, onPickSession, onNew, onClose }: any) {
  const [settings, setSettings] = useState(false);
  const [reading, setReading] = useState<{ head: string; changes: Change[] } | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [start, setStart] = useState(true);
  useDrafts();
  const addInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (adding) addInput.current?.focus(); }, [adding]);
  useEffect(() => {
    if (!addEffort) return;
    if (!listShown) onPeek();
    setAdding(true);
    addInput.current?.focus();
  }, [addEffort]);
  // One effort list: this window's first, then the rest, which carry their window's badge. Automation
  // runs aren't in it: the Automations row lists them.
  const listed = nestUnder(railOrder<Effort>(efforts.filter((e: Effort) => e.id !== RUNS)));
  const nested = (e: Effort) => !!e.under && listed.some((p: Effort) => p.id === e.under);
  // An area's goals show under it only while you're in the area or one of them; otherwise its row speaks for them.
  const goalsOf = (e: Effort) => listed.filter((g: Effort) => g.under === e.id);
  const openArea = listed.find((e: Effort) => e.id === selected)?.under ?? selected;
  const area = listed.find((e: Effort) => e.id === openArea);
  const shownRows = listed.filter((e: Effort) => !nested(e) || e.under === openArea);
  // A restart ends an open question unanswered, so these hold it back until you reply.
  const asking = sessions.filter((s: Session) => s.pending > 0).length;
  // Each effort folds its idle sessions you've read; which ones you've opened again is kept.
  const [idleOpen, setIdleOpen] = useState<string[]>(() => JSON.parse(localStorage.getItem(IDLE_KEY) ?? "[]"));
  const toggleIdle = (id: string) => setIdleOpen((cur) => {
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    localStorage.setItem(IDLE_KEY, JSON.stringify(next));
    return next;
  });
  const row = (e: Effort) => {
    const mine = sessions.filter((s: Session) => s.effortId === e.id);
    const ext = external.filter((x: External) => x.effortId === e.id);
    // A folded area counts its goals' sessions too, so nothing that needs you hides behind it.
    const folded = !nested(e) && e.id !== openArea ? goalsOf(e).map((g: Effort) => g.id) : [];
    const inside = sessions.filter((s: Session) => folded.includes(s.effortId));
    // Left, whether anything in it works; right, the most urgent thing its sessions want from you.
    const working = [...mine, ...inside].filter(works).length
      + ext.filter((x: External) => x.live && x.status === "running").length;
    const asks = [...mine.map(ask), ...inside.map(ask), ...ext.filter((x: External) => x.live).map(ask)];
    const drafts = [...mine, ...inside].filter((s: Session) => hasDraft(s.id)).length;
    const said = `${groupLabel(working, asks)}${drafts ? `, ${drafts} unsent draft${drafts > 1 ? "s" : ""}` : ""}`;
    const here = e.id === selected;
    return html`
      <div class=${`effort ${nested(e) ? "sub" : ""} ${here ? (shownId ? "current" : "sel") : ""}`} title=${`${e.name} · ${said}${e.area ? "\nArea: no goal, many topics" : ""}${e.goal && !e.area ? `\nGoal${e.goal.status === "active" ? "" : ` (${e.goal.status})`}: ${e.goal.text}` : ""}\n${e.dir}`} aria-current=${here && !shownId ? "true" : undefined}
        aria-label=${`${e.name}, ${said}`}
        ...${press(() => onSelect(e.id))}>
        <${Signal} status=${working ? "running" : "idle"} title="" />
        <span class="name">${e.name}</span>
        ${e.goal?.status === "met" && !e.area && html`<span class="met" role="img" aria-label="goal met" title="Goal met">✓</span>`}
        ${drafts > 0 && html`<${DraftMark} n=${drafts} />`}
        <span class="want-slot"><${AskMark} ask=${firstAsk(asks)} /></span>
      </div>
      ${here && !goalsShown(e) && (nested(e) ? html`<div class="in-goal">${tree(e, mine, ext)}</div>` : tree(e, mine, ext))}
      ${goalsShown(e) && withLead(mine).length > 0 && tree(e, withLead(mine), [])}`;
  };
  // An open area with goals shows its lead and the workers under it above the goals, not among its other sessions.
  const withLead = (mine: Session[]) => {
    const lead = mine.find((s: Session) => s.lead);
    if (!lead) return [];
    const byId = new Map(mine.map((s: Session) => [s.id, s]));
    const reaches = (s: Session | undefined, seen = new Set<string>()): boolean =>
      !!s && (s.id === lead.id || !seen.has(s.id) && reaches(byId.get(creatorOf(s) ?? ""), seen.add(s.id)));
    return mine.filter((s: Session) => reaches(s));
  };
  const tree = (e: Effort, mine: Session[], ext: External[]) => html`<${SessionTree} sessions=${mine} external=${ext} selected=${shownId} remembered=${lastOpened(e.id)} selectedAgent=${shownAgent} details=${details}
    foldable=${false}
    onSelect=${(id: string, agent?: string) => onPickSession(e.id, id, agent)} onClose=${onClose} />`;
  // An open area lists its goals first, so they stay put whichever of them you click, and then one
  // row for its own sessions, which lists them while you're in the area itself.
  const goalsShown = (e: Effort) => !nested(e) && e.id === openArea && goalsOf(e).length > 0;
  const areaSessions = (e: Effort) => {
    const led = new Set(withLead(sessions.filter((s: Session) => s.effortId === e.id)).map((s: Session) => s.id));
    const mine = sessions.filter((s: Session) => s.effortId === e.id && !led.has(s.id));
    const ext = external.filter((x: External) => x.effortId === e.id);
    if (!goalsShown(e) || !mine.length && !ext.length) return null;
    const open = e.id === selected;
    const said = plural(mine.length + ext.length, "other session");
    return html`
      <div class="effort sub area-sessions" aria-expanded=${open} title=${`Sessions in ${e.name} that aren't part of one of its goals`} aria-label=${`${said} in ${e.name}`}
        ...${press(() => onSelect(e.id))}>
        <span class="caret" aria-hidden="true">${open ? "▾" : "▸"}</span>
        <span class="name">${said}</span>
        <span class="want-slot"><${AskMark} ask=${firstAsk(mine.map(ask))} /></span>
      </div>
      ${open && html`<div class="in-goal">${tree(e, mine, ext)}</div>`}`;
  };
  const runs = sessions.filter((s: Session) => s.effortId === RUNS);
  const inRuns = selected === AUTOMATIONS || selected === RUNS;
  // Terminals and jobs lists the same rows wherever you are: what's running, then ended ones only
  // once you open them, plus the one you're reading so its row stays highlighted.
  const [showEnded, setShowEnded] = useState(() => localStorage.getItem(ENDED_KEY) === "open");
  const toggleEnded = () => setShowEnded((open) => { localStorage.setItem(ENDED_KEY, open ? "closed" : "open"); return !open; });
  const byKind = (a: External, b: External) => Number(!!a.background) - Number(!!b.background);
  const liveUnfiled = unfiled.filter((x: External) => x.live).sort(byKind);
  const endedUnfiled = unfiled.filter((x: External) => !x.live).sort(byKind);
  const endedShown = showEnded ? endedUnfiled : endedUnfiled.filter((x: External) => selected === TERMINAL && x.id === shownId);
  const foldLabel = phone ? "Hide the list" : listShown && !peeking ? "Fold the list" : "Keep the list open";
  const hasUrls = draft.split(/\s+/).some(isUrl);
  const questions = questionRows(sessions);
  const inEfforts = sessions.filter((s: Session) => s.effortId !== RUNS);
  // Unsent text in a session other than the one on screen, so the Efforts button says where it is.
  const draftsElsewhere = inEfforts.filter((s: Session) => s.id !== shownId && hasDraft(s.id)).length;
  const brokenAutomations = automations.filter((a: Automation) => a.error || a.problem).length;
  // Questions count under Waiting on you, so the other badges leave them out.
  const tabs: BarTab[] = [
    { id: "inbox", label: "Waiting on you", icon: ICONS.inbox, badge: { n: questions.length, tone: questions.length ? "need" : undefined } },
    { id: "efforts", label: "Efforts", icon: ICONS.efforts, drafts: draftsElsewhere, badge: badge([...inEfforts.map(ask), ...external.filter((x: External) => x.live && x.effortId).map(ask)].filter((a) => a !== "need")) },
    { id: "automations", label: "Automations", icon: ICONS.automations, badge: badge([...runs.map(ask), ...Array<Ask>(brokenAutomations).fill("failed")].filter((a) => a !== "need")) },
    { id: "terminals", label: "Terminals and jobs", icon: ICONS.terminals, badge: badge(liveUnfiled.map(ask)), hidden: !unfiled.length },
    { id: "extensions", label: "Extensions", icon: ICONS.extensions, badge: { n: 0 } },
    // An add-on's badge is its own count of what waits for you, or a dot when its page changed since you looked.
    ...addons.map((a: AddOn) => ({
      id: `addon:${a.id}` as Tab, label: a.disabled ? `${a.name} (turned off)` : a.name, addon: true, off: a.disabled, icon: html`<span class="addon-icon">${a.icon || [...a.name][0]?.toUpperCase()}</span>`,
      badge: a.count ? { n: a.count, tone: "need" as Ask } : { n: 0, dot: !!a.rev && (addonsSeen[a.id] ?? 0) < a.rev },
    })),
  ];
  const lit = tabs.find((t) => t.id === tab) ?? tabs[1];
  // The broker keeps the bar's order; a move shows at once and the broker's copy replaces it when it lands.
  const [movedTo, setMovedTo] = useState<string[]>();
  useEffect(() => setMovedTo(undefined), [brokerSettings.barOrder]);
  const savedOrder: string[] = movedTo ?? brokerSettings.barOrder ?? [];
  const ordered = barOrder(tabs, savedOrder);
  const moveTo = (id: Tab, target: Tab, after: boolean) => {
    const next = orderToSave(savedOrder, moveTab(ordered.map((t) => t.id), id, target, after), tabs.map((t) => t.id));
    setMovedTo(next);
    run(api("PATCH", "settings", { barOrder: next })).then((ok: boolean) => { if (!ok) setMovedTo(undefined); });
  };
  const content = tab === "inbox"
    ? html`<${QuestionTray} sessions=${sessions} shownId=${shownId} onPick=${(s: Session) => onPickSession(s.effortId, s.id)} />
      ${!questions.length && html`<p class="muted list-empty">Nothing is waiting on you.</p>`}`
    : tab === "automations"
    ? html`
      <${AutomationsRow} automations=${automations} runs=${runs} selected=${selected === AUTOMATIONS} current=${selected === RUNS} onSelect=${() => onSelect(AUTOMATIONS)} />
      <${SessionTree} sessions=${runs} external=${[]} selected=${selected === RUNS ? shownId : undefined} remembered=${lastOpened(RUNS)} selectedAgent=${shownAgent} details=${details} foldedLabel="earlier run"
        idleOpen=${idleOpen.includes(RUNS)} onToggleIdle=${() => toggleIdle(RUNS)}
        onSelect=${(id: string, agent?: string) => onPickSession(RUNS, id, agent)} onClose=${onClose} />`
    : tab === "terminals"
    ? html`
      <div class="tree" role="group">
        ${liveUnfiled.map((x: External) => html`<${ExternalRow} x=${x} selected=${selected === TERMINAL ? shownId : undefined} onSelect=${(id: string) => onPickSession(TERMINAL, id)} />`)}
        ${!liveUnfiled.length && html`<p class="muted list-empty">Nothing is running outside Switchyard.</p>`}
        ${endedUnfiled.length > 0 && html`
          <div class="sess ended-toggle" aria-expanded=${showEnded} title="Terminals and jobs that ended in the last day" ...${press(toggleEnded)}>
            <span class="caret" aria-hidden="true">${showEnded ? "▾" : "▸"}</span>
            <span class="title">${endedUnfiled.length} ended</span>
          </div>`}
        ${endedShown.map((x: External) => html`<${ExternalRow} x=${x} selected=${selected === TERMINAL ? shownId : undefined} onSelect=${(id: string) => onPickSession(TERMINAL, id)} />`)}
      </div>`
    : html`
      <button class="ghost new-effort start-anything" aria-label="New session" title=${withKeys("New session: start anywhere, and it files itself under the goal or area it belongs to", "new-session")} onClick=${() => onNew("scratch")}>
        <span class="plus" aria-hidden="true">+</span><span class="name">New session</span>
      </button>
      ${shownRows.map((e: Effort) => html`${row(e)}${area && goalsOf(area).at(-1) === e ? areaSessions(area) : null}`)}
      <button class="ghost new-effort" aria-label="New effort" title=${withKeys("New effort: a name, or issue and PR links", "new-effort")} aria-keyshortcuts=${shortcut("new-effort").aria} aria-expanded=${adding} onClick=${() => setAdding(!adding)}>
        <span class="plus" aria-hidden="true">+</span><span class="name">New effort</span>
      </button>
      ${adding && html`<form class="add" onSubmit=${(ev: Event) => { ev.preventDefault(); setAdding(false); onCreate(draft, start); setDraft(""); }}>
            <input ref=${addInput} aria-label="New effort: a name, or issue and PR links" placeholder="Name, or issue/PR links" value=${draft} onInput=${(e: any) => setDraft(e.target.value)} onKeyDown=${(ev: KeyboardEvent) => ev.key === "Escape" && setAdding(false)} />
            ${hasUrls && html`<label class="check"><input type="checkbox" checked=${start} onChange=${(e: any) => setStart(e.target.checked)} /> Start a session on it</label>`}
          </form>`}`;
  return html`
    <nav class="bar" aria-label="Switchyard">
      <div class="bar-logo" title="Switchyard"><${Logo} /></div>
      ${!connected && html`<span class="offline" role="status" title="Not connected to the broker">offline</span>`}
      <${BarTabs} tabs=${ordered} tab=${tab} onTab=${onTab} onMove=${moveTo} />
      <div class="rail-bottom">
      <${LocalServers} servers=${servers} sessions=${sessions} onPickSession=${onPickSession} />
      <${Notices} notices=${notices} />
      ${reading && html`<${WhatsNew} changes=${reading.changes} stale=${!!stale} onClose=${() => { onNewsSeen(reading.head); setReading(null); }} />`}
      <div class="rail-foot">
        ${news && html`<${NewsButton} count=${news.changes.length} onOpen=${() => setReading(news)} />`}
        <${StatusChip} r=${resources} restart=${restart} asking=${asking} stale=${!!stale}
          onNews=${() => news ? setReading(news) : api("GET", "changes").then(setReading, () => {})} />
        <button class="ghost small find-button" aria-label="Find a session" title=${withKeys("Find any session or effort, including closed ones", "finder")} aria-keyshortcuts=${shortcut("finder").aria} onClick=${onFind}><svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><circle cx="6.5" cy="6.5" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 10l4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
        <button class=${`ghost small shell-button ${shellOpen ? "on" : ""}`} aria-label="Shell" aria-pressed=${!!shellOpen} title=${withKeys("A shell on this Mac, in the session's folder", "shell")} aria-keyshortcuts=${shortcut("shell").aria} onClick=${onShell}><svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15"><rect x="1" y="2.5" width="14" height="11" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4 6l2.2 2L4 10M8 10.5h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button class="ghost small keys-button" aria-label="Keyboard shortcuts" title=${withKeys("Keyboard shortcuts", "help")} aria-keyshortcuts=${shortcut("help").aria} onClick=${onHelp}><svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15"><rect x="1" y="3.5" width="14" height="9" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4 6.5h1M7.5 6.5h1M11 6.5h1M4.5 9.5h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>
        <button class="ghost small settings-button" aria-label="Settings" title="Settings" onClick=${() => setSettings(true)}>${GEAR}</button>
        ${hasList(tab) && html`<button class="ghost small fold" aria-label=${foldLabel} title=${`${foldLabel} (⌘\\)`} aria-keyshortcuts="Meta+Backslash" onClick=${onToggleRail}>${listShown && !peeking ? "«" : "»"}</button>`}
      </div>
      </div>
      ${settings && html`<${Settings} broker=${brokerSettings} quietNow=${quietNow} run=${run} onClose=${() => setSettings(false)} />`}
    </nav>
    ${listShown && html`
      <nav class=${`rail ${peeking ? "peek" : ""}`} aria-label=${lit.label}>
        <div class="list-head">
          <h2 class="section"><span class="label">${lit.label}</span></h2>
          ${phone && html`<button class="ghost list-close" aria-label="Hide the list" onClick=${onToggleRail}>×</button>`}
        </div>
        <div class="rail-list">${content}</div>
        ${!AWAY && typeof Notification !== "undefined" && Notification.permission === "default" && html`
          <button class="ghost small enable-notifications" onClick=${() => Notification.requestPermission()}>Enable notifications</button>`}
      </nav>`}`;
}

type BarTab = { id: Tab; label: string; icon: unknown; badge: { n: number; tone?: Ask; dot?: boolean }; drafts?: number; hidden?: boolean; addon?: boolean; off?: boolean };

// How long a finger holds a bar button to pick it up, and how far it may wander meanwhile (px).
const LIFT_MS = 450, LIFT_SLOP = 10;

// The icon bar's buttons, in the order given. Drag one to a new slot (on a touchscreen, press and
// hold it first), or focus it and press ⌥↑ or ⌥↓ (⌥← ⌥→ when the bar runs along the bottom);
// `onMove` says where it went.
function BarTabs({ tabs, tab, onTab, onMove }: { tabs: BarTab[]; tab: Tab; onTab: (t: Tab) => void; onMove: (id: Tab, target: Tab, after: boolean) => void }) {
  const shown = tabs.filter((t) => !t.hidden);
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: Tab; at?: number; lifted?: boolean }>();
  const touchedAt = useRef(0);
  const [said, setSaid] = useState("");
  const refocus = useRef<Tab | undefined>(undefined);
  const droppedAt = useRef(0);
  // Moving a button in the DOM drops focus from it, so a keyboard move puts focus back.
  useEffect(() => {
    if (!refocus.current) return;
    box.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(refocus.current)}"]`)?.focus();
    refocus.current = undefined;
  });

  // `slot` is the gap to drop into: 0 before the first button, shown.length after the last.
  const moveInto = (id: Tab, slot: number) => {
    const from = shown.findIndex((t) => t.id === id);
    if (from < 0 || slot === from || slot === from + 1) return;
    const after = slot >= shown.length;
    onMove(id, shown[after ? shown.length - 1 : slot].id, after);
    setSaid(`Moved ${shown[from].label} to position ${slot > from ? slot : slot + 1} of ${shown.length}`);
  };

  const slotAt = (x: number, y: number): { slot: number; at?: number } => {
    const el = box.current!;
    const row = getComputedStyle(el).flexDirection === "row";
    const rects = [...el.querySelectorAll<HTMLElement>("button.tab[data-tab]")].map((b) => b.getBoundingClientRect());
    const start = (r: DOMRect) => (row ? r.left : r.top), end = (r: DOMRect) => (row ? r.right : r.bottom);
    const p = row ? x : y;
    let slot = rects.findIndex((r) => p < (start(r) + end(r)) / 2);
    if (slot < 0) slot = rects.length;
    const edge = slot === 0 ? start(rects[0]) - 2 : slot === rects.length ? end(rects[slot - 1]) + 2 : (end(rects[slot - 1]) + start(rects[slot])) / 2;
    const box0 = el.getBoundingClientRect();
    return { slot, at: edge - (row ? box0.left - el.scrollLeft : box0.top - el.scrollTop) };
  };

  // A mouse or pen drags once it moves 5px. A finger has to hold still for LIFT_MS first, the way
  // a phone's home screen works, so a tap still switches tabs and a swipe still scrolls.
  const press = (e: PointerEvent, id: Tab) => {
    if (e.button !== 0) return;
    const touch = e.pointerType === "touch";
    if (touch) touchedAt.current = Date.now();
    const sx = e.clientX, sy = e.clientY;
    let lifted = !touch, dragging = false;
    const from = shown.findIndex((t) => t.id === id);
    const lift = touch ? setTimeout(() => {
      lifted = dragging = true;
      navigator.vibrate?.(10);
      setDrag({ id, lifted: true });
    }, LIFT_MS) : undefined;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const far = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (!lifted) { if (far > LIFT_SLOP) stop(); return; }
      if (!dragging && far < 5) return;
      dragging = true;
      document.documentElement.classList.add("bar-dragging");
      const { slot, at } = slotAt(ev.clientX, ev.clientY);
      setDrag({ id, lifted: touch, at: slot === from || slot === from + 1 ? undefined : at });
    };
    // Once a finger has lifted a button the page mustn't scroll under it; before that it scrolls as usual.
    const hold = (ev: TouchEvent) => {
      if (ev.touches.length > 1) return stop();
      if (lifted && touch && ev.cancelable) ev.preventDefault();
    };
    const another = (ev: PointerEvent) => { if (ev.pointerId !== e.pointerId) stop(); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) stop(); };
    const stop = () => {
      clearTimeout(lift);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("pointerdown", another, true);
      window.removeEventListener("touchmove", hold);
      window.removeEventListener("keydown", key, true);
      document.documentElement.classList.remove("bar-dragging");
      setDrag(undefined);
      if (dragging) droppedAt.current = Date.now();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const was = dragging;
      stop();
      if (was) moveInto(id, slotAt(ev.clientX, ev.clientY).slot);
    };
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape" && dragging) { ev.preventDefault(); ev.stopPropagation(); stop(); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("pointerdown", another, true);
    window.addEventListener("touchmove", hold, { passive: false });
    window.addEventListener("keydown", key, true);
  };

  const keys = (e: KeyboardEvent, id: Tab) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const back = e.key === "ArrowUp" || e.key === "ArrowLeft", on = e.key === "ArrowDown" || e.key === "ArrowRight";
    if (!back && !on) return;
    e.preventDefault();
    const from = shown.findIndex((t) => t.id === id);
    if (back ? from === 0 : from === shown.length - 1) return setSaid(`${shown[from].label} is already ${back ? "first" : "last"}`);
    refocus.current = id;
    moveInto(id, back ? from - 1 : from + 2);
  };

  // The rule between the fixed places and the add-ons only means something while they're still in two groups.
  const firstAddOn = shown.findIndex((t) => t.addon);
  const grouped = firstAddOn > 0 && shown.slice(firstAddOn).every((t) => t.addon);
  const items: unknown[] = [];
  shown.forEach((t, i) => {
    if (grouped && i === firstAddOn) items.push(html`<div key="sep" class="bar-sep" role="separator"></div>`);
    const label = (t.badge.n ? `${t.label}, ${t.badge.n} ${t.id === "inbox" ? `question${t.badge.n === 1 ? "" : "s"}` : `want${t.badge.n === 1 ? "s" : ""} you`}` : t.badge.dot ? `${t.label}, changed since you looked` : t.label)
      + (t.drafts ? `, ${t.drafts} unsent draft${t.drafts > 1 ? "s" : ""}` : "");
    items.push(html`
      <button key=${t.id} data-tab=${t.id} class=${`ghost tab ${t.id === tab ? "on" : ""} ${t.off ? "off" : ""} ${drag?.id === t.id ? `dragging ${drag.lifted ? "lifted" : ""}` : ""}`} aria-current=${t.id === tab ? "true" : undefined} aria-label=${label} title=${label}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onPointerDown=${(e: PointerEvent) => press(e, t.id)} onContextMenu=${(e: Event) => { if (Date.now() - touchedAt.current < 2000) e.preventDefault(); }} onKeyDown=${(e: KeyboardEvent) => keys(e, t.id)}
        onClick=${() => { if (Date.now() - droppedAt.current > 300) onTab(t.id); }}>
        ${t.icon}
        ${t.badge.n > 0 && html`<span class=${`badge ask-${t.badge.tone}`} aria-hidden="true">${t.badge.n > 99 ? "99+" : t.badge.n}</span>`}
        ${t.badge.dot && html`<span class="badge dot" aria-hidden="true"></span>`}
        ${!!t.drafts && html`<span class="tab-draft" aria-hidden="true">${PENCIL}</span>`}
      </button>`);
  });
  return html`
    <div class="bar-tabs" ref=${box}>
      ${items}
      ${drag?.at !== undefined && html`<div class="bar-drop" aria-hidden="true" style=${{ "--at": `${drag.at}px` }}></div>`}
      <span class="sr-only" role="status" aria-live="polite">${said}</span>
    </div>`;
}

const GEAR = html`<svg class="gear" aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M8 0a8.2 8.2 0 0 1 .701.031C9.444.095 9.99.645 10.16 1.29l.288 1.107c.018.066.079.158.212.224.231.114.454.243.668.386.123.082.233.09.299.071l1.103-.303c.644-.176 1.392.021 1.82.63.27.385.506.792.704 1.218.315.675.111 1.422-.364 1.891l-.814.806c-.049.048-.098.147-.088.294.016.257.016.515 0 .772-.01.147.038.246.088.294l.814.806c.475.469.679 1.216.364 1.891a7.977 7.977 0 0 1-.704 1.217c-.428.61-1.176.807-1.82.63l-1.102-.302c-.067-.019-.177-.011-.3.071a5.909 5.909 0 0 1-.668.386c-.133.066-.194.158-.211.224l-.29 1.106c-.168.646-.715 1.196-1.458 1.26a8.006 8.006 0 0 1-1.402 0c-.743-.064-1.289-.614-1.458-1.26l-.289-1.106c-.018-.066-.079-.158-.212-.224a5.738 5.738 0 0 1-.668-.386c-.123-.082-.233-.09-.299-.071l-1.103.303c-.644.176-1.392-.021-1.82-.63a8.12 8.12 0 0 1-.704-1.218c-.315-.675-.111-1.422.363-1.891l.815-.806c.05-.048.098-.147.088-.294a6.214 6.214 0 0 1 0-.772c.01-.147-.038-.246-.088-.294l-.815-.806C.635 6.045.431 5.298.746 4.623a7.92 7.92 0 0 1 .704-1.217c.428-.61 1.176-.807 1.82-.63l1.102.302c.067.019.177.011.3-.071.214-.143.437-.272.668-.386.133-.066.194-.158.211-.224l.29-1.106C6.009.645 6.556.095 7.299.03 7.53.01 7.764 0 8 0Zm-.571 1.525c-.036.003-.108.036-.137.146l-.289 1.105c-.147.561-.549.967-.998 1.189-.173.086-.34.183-.5.29-.417.278-.97.423-1.529.27l-1.103-.303c-.109-.03-.175.016-.195.045-.22.312-.412.644-.573.99-.014.031-.021.11.059.19l.815.806c.411.406.562.957.53 1.456a4.709 4.709 0 0 0 0 .582c.032.499-.119 1.05-.53 1.456l-.815.806c-.081.08-.073.159-.059.19.162.346.353.677.573.989.02.03.085.076.195.046l1.102-.303c.56-.153 1.113-.008 1.53.27.161.107.328.204.501.29.447.222.85.629.997 1.189l.289 1.105c.029.109.101.143.137.146a6.6 6.6 0 0 0 1.142 0c.036-.003.108-.036.137-.146l.289-1.105c.147-.561.549-.967.998-1.189.173-.086.34-.183.5-.29.417-.278.97-.423 1.529-.27l1.103.303c.109.029.175-.016.195-.045.22-.313.411-.644.573-.99.014-.031.021-.11-.059-.19l-.815-.806c-.411-.406-.562-.957-.53-1.456a4.709 4.709 0 0 0 0-.582c-.032-.499.119-1.05.53-1.456l.815-.806c.081-.08.073-.159.059-.19a6.464 6.464 0 0 0-.573-.989c-.02-.03-.085-.076-.195-.046l-1.102.303c-.56.153-1.113.008-1.53-.27a4.44 4.44 0 0 0-.501-.29c-.447-.222-.85-.629-.997-1.189l-.289-1.105c-.029-.11-.101-.143-.137-.146a6.6 6.6 0 0 0-1.142 0ZM11 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9.5 8a1.5 1.5 0 1 0-3.001.001A1.5 1.5 0 0 0 9.5 8Z"/></svg>`;
const svg = (body: unknown) => html`<svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
// The icon bar's places: a tray for questions, stacked tracks for efforts, a loop for automations,
// a prompt for terminals, and blocks for extensions.
const ICONS = {
  inbox: svg(html`<path d="M3 11.5 5 4.5h10l2 7v4H3z" /><path d="M3 11.5h4l1 2h4l1-2h4" />`),
  efforts: svg(html`<path d="M3 5h14M3 10h14M3 15h9" />`),
  automations: svg(html`<path d="M16 9.5A6 6 0 0 0 5 6.2M4 10.5A6 6 0 0 0 15 13.8" /><path d="M5 3v3.3h3.3M15 17v-3.3h-3.3" />`),
  terminals: svg(html`<path d="m4 6 4 4-4 4M10 15h6" />`),
  extensions: svg(html`<rect x="3" y="3" width="6" height="6" rx="1" /><rect x="11" y="11" width="6" height="6" rx="1" /><rect x="3" y="11" width="6" height="6" rx="1" /><rect x="11.5" y="2.5" width="6" height="6" rx="1" transform="rotate(12 14.5 5.5)" />`),
};

// The app icon (icon.svg) without its tile, drawn in the theme's colours so it sits on the sidebar.
function Logo() {
  const straight = "M20 66V-2", branch = "M20 54C20 32 52 36 52 -2";
  const track = (d: string, id: string) => html`
    <path d=${d} fill="none" stroke="var(--dim)" stroke-width="14" stroke-dasharray="3.2 4" />
    <mask id=${id} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><path d=${d} fill="none" stroke="#fff" stroke-width="12.6" /><path d=${d} fill="none" stroke="#000" stroke-width="7.4" /></mask>
    <rect width="64" height="64" fill="var(--muted)" mask=${`url(#${id})`} />`;
  return html`<svg class="logo" aria-hidden="true" viewBox="8 0 52 64" width="17" height="20">
    <defs><clipPath id="logo-clip"><rect width="64" height="64" /></clipPath></defs>
    <g clip-path="url(#logo-clip)">${track(straight, "logo-straight")}${track(branch, "logo-branch")}
      <circle cx="33" cy="15" r="6" fill="var(--rail-bg)" /><circle cx="33" cy="15" r="4" fill="var(--green)" /></g>
  </svg>`;
}

// One process this size is worth naming even while memory is fine: it's usually a leak.
const BIG_PROCESS_MB = 3072;

// Dev servers sessions started on this Mac (see servers.ts): a dot that's green while the server
// answers, its address as a link, and the session that started it.
function LocalServers({ servers, sessions, onPickSession }: { servers: LocalServer[]; sessions: Session[]; onPickSession: (effortId: string, id: string) => void }) {
  if (!servers.length) return null;
  return html`
    <ul class="local-servers" aria-label="Local servers">
      ${servers.map((v) => {
        const starter = v.session ? sessions.find((x) => x.id === v.session) : undefined;
        const state = v.up ? "running" : "not answering";
        return html`
          <li class=${v.up ? "up" : "down"}>
            <a class="server-link" href=${v.url} target="_blank" rel="noreferrer" title=${`${v.name} is ${state}. Open ${v.url}`}>
              <span class="dot" role="img" aria-label=${state}></span><span class="label">${v.name}</span>
            </a>
            ${(starter || v.detail || !v.up) && html`<span class="server-about muted">
              ${!v.up && "not answering"}${!v.up && (starter || v.detail) && " · "}
              ${starter && html`<button class="link" title=${`Started by ${starter.title}. Open the session`} onClick=${() => onPickSession(starter.effortId, starter.id)}>${starter.title}</button>`}
              ${starter && v.detail && " · "}${v.detail}
            </span>`}
          </li>`;
      })}
    </ul>`;
}

// News from the scripts in Switchyard's notices.d (a server problem, say), kept out of every session.
function Notices({ notices }: { notices: Notice[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[aria-modal=true]")) { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [open]);
  const [checking, setChecking] = useState(false);
  // The open page, by its source: the notice's title changes as items are handled ("9 titles" → "8").
  const [page, setPage] = useState<string | null>(null);
  if (!notices.length && !page) return null;
  const tone = notices.some((n) => n.severity === "error") ? "error" : notices.some((n) => n.severity === "warning") ? "warning" : "info";
  const label = plural(notices.length, "notice");
  const check = () => {
    setChecking(true);
    api("POST", "notices").catch(() => {}).finally(() => setChecking(false));
  };
  return html`
    <div class=${`notices tone-${tone}`} ref=${box}>
      <button ref=${button} class="ghost small notices-toggle" aria-expanded=${open} aria-label=${`${label}${open ? "" : ", show them"}`}
        title=${notices.map((n) => `${n.severity}: ${n.title}`).join("\n")} onClick=${() => setOpen(!open)}>
        <span class="notices-mark" aria-hidden="true">!</span><span class="n">${notices.length}</span>
      </button>
      ${open && html`
        <div class="notices-pop" role="dialog" aria-label=${label}>
        <ul class="notices-list">
          ${notices.map((n) => html`
            <li class=${`tone-${n.severity}`} title=${`From ${n.source}`}>
              <span class="sev" role="img" aria-label=${n.severity}></span>
              <span>
                ${n.items ? html`<button class="link" title="Open its page to go through them" onClick=${() => setPage(n.source)}>${n.title}</button>`
                  : n.url ? html`<a href=${n.url} target="_blank" rel="noreferrer">${n.title}</a>` : n.title}
                ${n.detail && html`<span class="muted"> · ${n.detail}</span>`}
              </span>
            </li>`)}
        </ul>
        <button class="ghost small" disabled=${checking} onClick=${check}>${checking ? "Checking…" : "Check again"}</button>
        </div>`}
      ${page && html`<${NoticePage} source=${page} notice=${notices.find((n) => n.source === page && n.items) ?? null} onClose=${() => setPage(null)} />`}
    </div>`;
}

// A notice's own page: its items side by side with their buttons, which run the notice's script.
// A handled item drops off once the script's notices are read again.
function NoticePage({ source, notice, onClose }: { source: string; notice: Notice | null; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("header button")?.focus();
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".overlay.viewer")) { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", keys);
    return () => { document.removeEventListener("keydown", keys); opener?.focus(); };
  }, []);
  return html`
    <div class="overlay" onClick=${onClose}>
      <div ref=${box} role="dialog" aria-modal="true" aria-labelledby="notice-page-title" class="settings notice-page" onClick=${(e: Event) => e.stopPropagation()}>
        <header><h2 id="notice-page-title">${notice?.title ?? "Nothing left to go through"}</h2><button class="ghost small" aria-label="Close" title="Close (Esc)" onClick=${onClose}>×</button></header>
        <${NoticeItems} notice=${notice}
          act=${(action: string, target?: ActTarget) => call("POST", `notices/${encodeURIComponent(source)}/act`, { action, ...actBody(target) })}
          imageSrc=${(name: string) => `/api/notices/${encodeURIComponent(source)}/file?name=${encodeURIComponent(name)}`} />
      </div>
    </div>`;
}

// A notice's items with their buttons, on a notice's page or an add-on's. A click runs the script
// behind it through `act`, which resolves to what the script said. A page button with `selected`
// runs on every item ticked, in one `act`.
type ActTarget = string | string[] | undefined;
const actBody = (target: ActTarget) => typeof target === "string" ? { item: target } : target ? { items: target } : {};
const DONE_MS = 2000;
function NoticeItems({ notice, act, imageSrc }: { notice: Notice | null; act: (action: string, target?: ActTarget) => Promise<{ message?: string }>; imageSrc: (name: string) => string }) {
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [said, setSaid] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  // Items just handled: each stays where it was with a tick for DONE_MS, even once the list drops it.
  const [done, setDone] = useState<Record<string, { item: NoticeItem; at: number; message: string }>>({});
  const items = notice?.items ?? [];
  const bulk = (notice?.actions ?? []).filter((a) => a.selected);
  const pageActions = (notice?.actions ?? []).filter((a) => !a.selected);
  const pickable = (item: NoticeItem) => bulk.some((b) => item.actions?.some((a) => a.id === b.id));
  const live = new Set(items.map((i) => i.id));
  const ticked = picked.filter((id) => live.has(id) && !(id in busy) && !(id in done));
  const finish = (ids: string[], message: string) => {
    if (!ids.length) return;
    const at = Object.fromEntries(items.map((i, n) => [i.id, n]));
    setDone((d) => ({ ...d, ...Object.fromEntries(ids.flatMap((id) => { const item = items.find((i) => i.id === id); return item ? [[id, { item, at: at[id], message }]] : []; })) }));
    setPicked((p) => p.filter((id) => !ids.includes(id)));
    setTimeout(() => setDone((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !ids.includes(id)))), DONE_MS);
  };
  const press = async (a: NoticeAction, item?: NoticeItem) => {
    const ids = item ? [item.id] : a.selected ? ticked : [];
    if (a.selected && !ids.length) return;
    const keys = ids.length ? ids : [""];
    if (a.confirm && !await askOk({ title: a.selected ? `${a.confirm} (${ids.length} item${ids.length === 1 ? "" : "s"})` : a.confirm, ok: a.label })) return;
    setBusy((b) => ({ ...b, ...Object.fromEntries(keys.map((k) => [k, a.id])), ...(a.selected ? { "": a.id } : {}) }));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k) && !(a.selected && k === ""))));
    act(a.id, item ? item.id : a.selected ? ids : undefined)
      .then((r: { message?: string }) => {
        const message = r.message ?? `${a.label}: done${item ? ` for ${item.title}` : ""}`;
        if (item) finish(ids, message);
        else { setSaid(message); finish(ids, "Done"); }
      }, (e: Error) => setErrors((x) => ({ ...x, [item?.id ?? ""]: e.message })))
      .finally(() => setBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !keys.includes(k) && !(a.selected && k === "")))));
  };
  const label = (a: NoticeAction, key: string) => busy[key] === a.id ? `${a.busy ?? a.label}…` : a.selected ? `${a.label}${ticked.length ? ` (${ticked.length})` : ""}` : a.label;
  const buttons = (list: NoticeAction[] | undefined, item?: NoticeItem) => {
    const key = item?.id ?? "";
    if (item && key in done) return html`<div class="notice-actions"><span class="notice-done" role="status">✓ ${done[key].message}</span></div>`;
    return list?.length ? html`
    <div class="notice-actions">
      ${list.map((a) => html`<button class=${a.tone ?? ""} disabled=${key in busy || (a.selected && !ticked.length)} onClick=${() => press(a, item)}>${label(a, key)}</button>`)}
      ${errors[key] && html`<span class="notice-error" role="alert">${errors[key]}</span>`}
    </div>` : null;
  };
  const cellOf = (c: NoticeCell | undefined, label: string, side: string) => {
    if (c === undefined) return html`<span class="muted">—</span>`;
    if (typeof c === "string") return c;
    const src = imageSrc(c.image);
    return html`<button class="shot" title="View larger" onClick=${(e: MouseEvent) => openImage(src, e.currentTarget as HTMLElement)}><img src=${src} alt=${`${label}, ${side}`} loading="lazy" /></button>`;
  };
  const [before, after] = notice?.columns ?? ["Before", "After"];
  const shown = [...items];
  for (const [id, d] of Object.entries(done).sort((x, y) => x[1].at - y[1].at)) if (!live.has(id)) shown.splice(Math.min(d.at, shown.length), 0, d.item);
  const choosable = items.filter((i) => pickable(i) && !(i.id in busy) && !(i.id in done));
  const all = choosable.length > 0 && choosable.every((i) => ticked.includes(i.id));
  const tick = (id: string, on: boolean) => setPicked((p) => on ? [...p.filter((x) => x !== id), id] : p.filter((x) => x !== id));
  return html`
    ${notice?.detail && html`<p class="muted">${notice.detail}</p>`}
    ${buttons(pageActions.length ? pageActions : undefined)}
    ${bulk.length > 0 && choosable.length > 0 && html`
      <div class="notice-actions notice-bulk">
        <label><input type="checkbox" checked=${all} onChange=${(e: Event) => setPicked((e.target as HTMLInputElement).checked ? choosable.map((i) => i.id) : [])} /> All ${choosable.length}</label>
        ${bulk.map((a) => html`<button class=${a.tone ?? ""} disabled=${"" in busy || !ticked.length} onClick=${() => press(a)}>${label(a, "")}</button>`)}
      </div>`}
    <p class="notice-said" role="status">${said}</p>
    ${shown.map((item) => html`
      <article key=${item.id} aria-busy=${item.id in busy} class=${item.id in done ? "done" : ""}>
        <h3>
          ${pickable(item) && !(item.id in done) && html`<input type="checkbox" aria-label=${`Tick ${item.title}`} disabled=${item.id in busy} checked=${picked.includes(item.id)} onChange=${(e: Event) => tick(item.id, (e.target as HTMLInputElement).checked)} />`}
          ${item.url ? html`<a href=${item.url} target="_blank" rel="noreferrer">${item.title}</a>` : item.title}
        </h3>
        ${item.detail && html`<p class="muted">${item.detail}</p>`}
        ${item.rows?.length && html`
          <table class="notice-rows">
            <thead><tr><td></td><th scope="col">${before}</th><th scope="col">${after}</th></tr></thead>
            <tbody>${item.rows.map((r) => html`<tr><th scope="row">${r.label}</th><td>${cellOf(r.before, `${item.title} ${r.label}`, before)}</td><td>${cellOf(r.after, `${item.title} ${r.label}`, after)}</td></tr>`)}</tbody>
          </table>`}
        ${buttons(item.actions, item)}
      </article>`)}
    ${notice && !shown.length && html`<p>Nothing left to go through.</p>`}`;
}

function MemoryMeter({ r }: { r: Resources | null }) {
  // A broker from before this meter sends no totals; it shows again once the broker restarts.
  if (!r?.totalMB) return null;
  const tone = r.level >= 4 || r.availablePct < 15 ? "bad" : !r.ok ? "warn" : "good";
  const big = r.biggest && `${r.biggest.name} (pid ${r.biggest.pid}) ${gb(r.biggest.mb)}`;
  return html`
    <div class=${`memory ${tone}`} title=${`Memory pressure level ${r.level} (1 is normal), and the Mac can hand out ${r.availablePct}% of memory before it starts compressing. New and resumed sessions wait, and idle ones park, when memory is tight.${big ? `\nBiggest process: ${big}` : ""}`}>
      <div class="bar"><div style=${`width:${Math.round((100 * r.usedMB) / r.totalMB)}%`}></div></div>
      <div>Mac ${gb(r.usedMB)} of ${gb(r.totalMB)} in use</div>
      <div class="muted">Switchyard ${gb(r.ownMB)}${r.other.count ? ` · other Copilot ${r.other.count} (${gb(r.other.mb)})` : ""}</div>
      ${big && (tone !== "good" || r.biggest!.mb >= BIG_PROCESS_MB) && html`<div class="muted" role="status">Biggest: ${big}</div>`}
      ${r.queued.length > 0 && html`<div class="queued" role="status" title=${`Waiting for memory: ${r.queued.join("; ")}`}>Waiting for memory: ${r.queued.join("; ")}</div>`}
    </div>`;
}

// Opens What's new straight away, with the number of changes you haven't read on it. Once they're
// read, the status popup's What's new button shows the newest few again.
function NewsButton({ count, onOpen }: { count: number; onOpen: () => void }) {
  const said = `What's new in Switchyard: ${count} change${count === 1 ? "" : "s"}`;
  return html`
    <button class="ghost small news-button" aria-label=${said} title=${said} onClick=${onOpen}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13"><path fill="currentColor" d="M8 0.5c.3 3.6 1.9 5.2 5.5 5.5C9.9 6.3 8.3 7.9 8 11.5 7.7 7.9 6.1 6.3 2.5 6 6.1 5.7 7.7 4.1 8 .5Zm5 8.5c.15 1.75.85 2.45 2.6 2.6-1.75.15-2.45.85-2.6 2.6-.15-1.75-.85-2.45-2.6-2.6 1.75-.15 2.45-.85 2.6-2.6Z"/></svg>
      <span class="count" aria-hidden="true">${count > 99 ? "99+" : count}</span>
    </button>`;
}

// When a page update applies itself, and what's holding it off if anything is.
const updateNote = () => {
  const why = holdReason();
  return `It reloads itself once you've been in another window for a few seconds${why ? `, but not while ${why}` : ""}.`;
};

// Memory, and whether Switchyard has an update or restart waiting, in one small button at the foot.
// It turns amber only when memory is tight or a restart is held up by a question you haven't answered.
function StatusChip({ r, restart, asking, stale, onNews }: { r: Resources | null; restart?: { reason: string; waitingFor: string[] }; asking: number; stale: boolean; onNews: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [open]);
  const tight = !!r?.totalMB && (r.level >= 4 || r.availablePct < 15 || !r.ok || r.queued.length > 0);
  const held = !!restart && asking > 0;
  const tone = r?.totalMB && (r.level >= 4 || r.availablePct < 15) ? "bad" : tight || held ? "warn" : "good";
  const label = held ? "Restart waits" : stale ? "Update" : "";
  // An update or held restart takes the memory figure's place; the bar still shows memory.
  const memory = r?.totalMB ? `${Math.round(r.usedMB / 1024)}/${Math.round(r.totalMB / 1024)}\u00a0GB` : "";
  const restartText = restart && `${restart.reason === "/restart" || restart.reason === "restart requested" ? "Restart queued" : `${restart.reason} ready`}: restarts when ${restart.waitingFor.length} busy session${restart.waitingFor.length === 1 ? "" : "s"} finish${restart.waitingFor.length === 1 ? "es" : ""}${asking ? ` · ${asking} need${asking === 1 ? "s" : ""} your answer` : ""}`;
  const said = [memory && `Mac memory ${memory} in use`, tight && "memory is tight", restartText, stale && "a page update is ready"].filter(Boolean).join(", ");
  return html`
    <div class="status" ref=${box}>
      ${open && html`
        <div class="status-pop" id="status-pop" role="dialog" aria-label="Memory and updates">
          <${MemoryMeter} r=${r} />
          ${restartText && html`<div class=${held ? "restart-note" : "muted"} title=${restart!.waitingFor.join("\n")}>${restartText}</div>`}
          ${stale && html`<div class="muted">This window has an update ready. ${updateNote()}</div>`}
          ${stale && html`<button class="small" title="Your unsent text and pictures are kept" onClick=${() => location.reload()}>Reload for the update · ⌘R</button>`}
          <button class="ghost small news-link" onClick=${() => { setOpen(false); onNews(); }}>What's new in Switchyard</button>
        </div>`}
      <button ref=${button} class=${`ghost small chip tone-${tone}`} aria-expanded=${open} aria-controls="status-pop" aria-label=${`Memory and updates: ${said || "nothing to report"}`} title="Memory and updates"
        onClick=${() => setOpen(!open)}>
        ${r?.totalMB ? html`<span class="mini" aria-hidden="true"><span style=${`width:${Math.round((100 * r.usedMB) / r.totalMB)}%`}></span></span>` : ""}
        ${memory && !label && html`<span class="label">${memory}</span>`}
        ${label && html`<span class="dot" aria-hidden="true"></span><span class="label said">${label}</span>`}
      </button>
    </div>`;
}

// One line per session, so the folded sidebar stays dense. Sessions that want nothing from you, and
// whose last reply you've read, fold into one "idle" row. Each row has two marks: on the left, what
// the session is doing (doing in rail.ts); on the right, the most urgent thing it or a session below
// it wants from you (ask). The row's tooltip and label say both in words.
// `foldable` false lists every session; automation runs fold their earlier ones behind a row.
function SessionTree({ sessions, external, selected, remembered, selectedAgent, details, idleOpen, onToggleIdle, foldedLabel = "idle", foldable = true, onSelect, onClose }: any) {
  const ids = new Set(sessions.map((s: Session) => s.id));
  const view = inView(sessions, [selected, remembered, ...sessions.filter((s: Session) => hasDraft(s.id)).map((s: Session) => s.id)]);
  const shown = foldable ? view.shown : new Set<string>(ids as Set<string>), folded = foldable ? view.folded : 0;
  const visible = (s: Session) => idleOpen || shown.has(s.id);
  const kids = new Map<string, Session[]>();
  for (const s of sessions as Session[]) {
    const by = creatorOf(s);
    if (by && ids.has(by)) kids.set(by, [...(kids.get(by) ?? []), s]);
  }
  // The effort's lead first, then what needs you, then what's working, then the rest by when they last did anything.
  const rank = (s: Session) => s.lead ? -1 : ask(s) === "need" ? 0 : works(s) ? 1 : 2;
  // A lead's workers fold into one row; which efforts have it open is kept.
  const [workersOpen, setWorkersOpen] = useState<string[]>(() => JSON.parse(localStorage.getItem(WORKERS_KEY) ?? "[]"));
  const toggleWorkers = (effortId: string) => setWorkersOpen((cur) => {
    const next = cur.includes(effortId) ? cur.filter((x) => x !== effortId) : [...cur, effortId];
    localStorage.setItem(WORKERS_KEY, JSON.stringify(next));
    return next;
  });
  const roots = (sessions as Session[]).filter((s) => !ids.has(creatorOf(s) ?? "")).sort((a, b) => rank(a) - rank(b) || b.lastActiveAt.localeCompare(a.lastActiveAt));

  // A parent can be idle while its children still work; show that instead of letting it look done.
  const below = (s: Session): Session[] => (kids.get(s.id) ?? []).flatMap((c) => [c, ...below(c)]);
  const subsOf = (s: Session) => s.subagents ?? [];
  const shownKids = (s: Session) => (kids.get(s.id) ?? []).filter(visible).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const workersShown = (lead: Session) => workersOpen.includes(lead.effortId) || below(lead).some((c) => c.id === selected);
  const rowsOf = (s: Session): number => 1 + subsOf(s).length + (s.lead
    ? (kids.get(s.id)?.length ? 1 + (workersShown(s) ? (kids.get(s.id) ?? []).reduce((n, c) => n + rowsOf(c), 0) : 0) : 0)
    : shownKids(s).reduce((n, c) => n + rowsOf(c), 0));
  // above: rows between this one and its parent's, so a lit track can reach all the way up.
  const node = (s: Session, depth: number, above = 0): unknown => {
    const busyKids = below(s).filter((c) => c.status === "running" || c.status === "waiting" || c.status === "starting" || ask(c) === "need");
    const kidsWaiting = busyKids.some((c) => ask(c) === "need");
    const ownBusy = s.status === "running" || s.status === "waiting" || s.status === "starting";
    // The track line into a child lights up while work is happening at or below it.
    const track = depth && (ownBusy || busyKids.length) ? (s.status === "waiting" || kidsWaiting ? "waiting" : "running") : "";
    const subs = subsOf(s);
    const busy = s.status === "running" || s.status === "starting" || s.status === "waiting" || s.pending > 0;
    const clouds = cloudRunning(s);
    const close = async (ev: MouseEvent) => {
      ev.stopPropagation();
      if (busy && !await askOk({ title: `Close "${s.title}"?`, text: "It's still working, and closing stops it.", ok: "Close" })) return;
      onClose(s.id);
    };
    const needKids = busyKids.filter((c) => ask(c) === "need").length;
    const workKids = busyKids.length - needKids;
    const state = `${s.elsewhere ? "open in a terminal" : s.pending ? "needs you" : s.askingLead ? "asking its lead" : s.resultWaiting ? "a background result is waiting for your next message" : s.turnOver ? waitLabel(s) : s.queued ? queuedLabel(s.queued) : s.status === "running" ? s.intent ?? "working" : s.status}${s.background ? ` · ${s.background.length} background command${s.background.length > 1 ? "s" : ""} running` : ""}${s.subagentsRunning && !s.turnOver ? ` · ${s.subagentsRunning} sub-agent${s.subagentsRunning > 1 ? "s" : ""}` : ""}${needKids ? ` · ${needKids} child${needKids > 1 ? "ren need" : " needs"} you` : ""}${workKids ? ` · ${workKids} child${workKids > 1 ? "ren" : ""} working` : ""}${clouds ? ` · ${cloudLabel(clouds).toLowerCase()}` : ""}${s.remote ? ` · in the cloud on ${s.remote.repo}` : ""}`;
    const modeNote = s.mode && s.mode !== "autopilot" ? ` · ${s.mode} mode` : "";
    const todoNote = s.todos ? ` · ${todoCount(s.todos)}${s.todos.now.length ? ` · now: ${s.todos.now.join("; ")}` : ""}` : "";
    const notes = `${modeNote}${todoNote}${s.unread ? " · unread" : ""}${hasDraft(s.id) ? " · unsent draft" : ""}`;
    const sel = s.id === selected && !selectedAgent;
    return html`
      <div class=${`sess ${depth ? "child" : ""} ${track && `track-${track}`} ${sel ? "sel" : ""}`} style=${`--depth:${depth};--above:${above}`} title=${`${s.title}\n${state}${notes}`} aria-label=${`${s.title}, ${state.replaceAll(" ·", ",")}${notes.replaceAll(" ·", ",")}`} aria-current=${sel ? "true" : undefined} ...${press(() => onSelect(s.id))}>
        <span class="light"><${Signal} status=${doing(s)} title="" cloud=${clouds > 0 || !!s.remote} /></span>
        <span class=${`title ${s.unread ? "unread" : ""}`}>${shortenLinks(s.title)}</span>
        ${s.queued && html`<span class="queued-badge" title=${queuedLabel(s.queued)}>queued</span>`}
        ${s.lead && html`<span class="lead-mark" title="This effort's lead: the conversation you type to. It starts workers and answers their questions.">lead</span>`}
        ${hasDraft(s.id) && html`<${DraftMark} />`}
        ${!!s.askingLead && html`<span class="asking-lead" role="img" aria-label="asking its lead" title="Asking its lead. It reaches you if the lead doesn't answer within 10 minutes; open it to answer yourself.">?</span>`}
        ${s.todos && html`<${TodoRing} todos=${s.todos} />`}
        ${s.mode && s.mode !== "autopilot" && html`<span class="mode-badge" title=${s.mode === "interactive" ? "Interactive: stops to ask before using tools" : "Plan mode"}>${s.mode}</span>`}
        ${!!s.schedules && html`<${ScheduleMark} s=${s} compact=${true} onOpen=${() => onSelect(s.id)} />`}
        <${AskMark} ask=${firstAsk([ask(s), kidsWaiting ? "need" : undefined])} />
        ${!s.elsewhere && html`<button class="close-sess" aria-label=${`Close ${s.title}`} title=${s.remote && !s.remote.ended ? "Close session: stop it and delete its cloud sandbox. The transcript stays; find it with ⌘K." : "Close session: stop it, park it and take it out of the list. Nothing is deleted; find it with ⌘K."} onClick=${close}>×</button>`}
      </div>
      ${subs.map((i) => html`<div class=${`sess child subagent ${s.id === selected && i.agentId === selectedAgent ? "sel" : ""}`} aria-current=${s.id === selected && i.agentId === selectedAgent ? "true" : undefined} style=${`--depth:${depth + 1}`} title=${`${i.name}\n${i.detail ?? "sub-agent"}`} ...${i.agentId ? press(() => onSelect(s.id, i.agentId)) : {}}><${Signal} status="running" title="" /><span class="title">${i.name}</span></div>`)}
      ${s.lead ? workers(s) : shownKids(s).reduce((out: { rows: number; html: unknown[] }, c) => ({ rows: out.rows + rowsOf(c), html: [...out.html, node(c, depth + 1, out.rows)] }), { rows: subs.length, html: [] }).html}`;
  };
  // "3 workers" under a lead, lit by the work below: green while any works, the mark for what wants you.
  const workers = (lead: Session): unknown => {
    const ws = [...(kids.get(lead.id) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (!ws.length) return null;
    const open = workersShown(lead);
    const all = below(lead);
    const working = all.filter(works).length, asking = all.reduce((n, c) => n + (c.askingLead ?? 0), 0);
    const asks = all.map(ask);
    const said = [groupLabel(working, asks), asking ? `${asking} asking the lead` : ""].filter(Boolean).join(", ");
    return html`
      <div class="sess child workers-toggle" style=${`--depth:1;--above:${subsOf(lead).length}`} aria-expanded=${open} title=${`Sessions working for the lead\n${said}`} aria-label=${`${plural(ws.length, "worker")}, ${said}`} ...${press(() => toggleWorkers(lead.effortId))}>
        <span class="light"><${Signal} status=${working ? "running" : all.some((c) => c.status === "failed") ? "failed" : "idle"} title="" /></span>
        <span class="caret" aria-hidden="true">${open ? "▾" : "▸"}</span>
        <span class="title">${plural(ws.length, "worker")}</span>
        ${asking > 0 && html`<span class="asking-lead" role="img" aria-label=${`${asking} asking the lead`} title="Asking the lead">?</span>`}
        <${AskMark} ask=${firstAsk(asks)} />
      </div>
      ${open && ws.reduce((out: { rows: number; html: unknown[] }, c) => ({ rows: out.rows + rowsOf(c), html: [...out.html, node(c, 2, out.rows)] }), { rows: 0, html: [] }).html}`;
  };

  const quietExt = (x: External) => foldable && !x.live && x.id !== selected;
  const hidden = folded + external.filter(quietExt).length;
  const listed = (s: Session) => shown.has(s.id);
  return html`
    <div class="tree" role="group">
      ${roots.filter(listed).map((s) => node(s, 0))}
      ${external.filter((x: External) => !quietExt(x)).map((x: External) => html`<${ExternalRow} x=${x} selected=${selected} onSelect=${onSelect} />`)}
      ${hidden > 0 && html`
        <div class="sess ended-toggle" aria-expanded=${!!idleOpen} title="Sessions that want nothing from you, and whose last reply you've read" ...${press(onToggleIdle)}>
          <span class="caret" aria-hidden="true">${idleOpen ? "▾" : "▸"}</span>
          <span class="title">${foldedLabel === "idle" ? `${hidden} idle` : plural(hidden, foldedLabel)}</span>
        </div>`}
      ${idleOpen && roots.filter((s) => !listed(s)).map((s) => node(s, 0))}
      ${idleOpen && external.filter(quietExt).map((x: External) => html`<${ExternalRow} x=${x} selected=${selected} onSelect=${onSelect} />`)}
    </div>`;
}

// How an automation's latest run is doing: a run that couldn't start counts as failed.
function runStatus(run: AutomationRun | undefined, sessions: Record<string, Session> | Session[]): Status {
  if (!run) return "parked";
  if (run.error) return "failed";
  const s = Array.isArray(sessions) ? sessions.find((x) => x.id === run.sessionId) : sessions[run.sessionId ?? ""];
  if (!s) return "parked";
  return s.pending ? "waiting" : s.status;
}

function AutomationsRow({ automations, runs, selected, current, onSelect }: { automations: Automation[]; runs: Session[]; selected: boolean; current: boolean; onSelect: () => void }) {
  const broken = automations.filter((a) => a.error || a.problem).length;
  const working = runs.filter(works).length;
  const asks = [...runs.map(ask), ...Array<Ask>(broken).fill("failed")];
  const said = groupLabel(working, asks);
  return html`
    <div class=${`effort ${selected ? "sel" : current ? "current" : ""}`} aria-current=${selected ? "true" : undefined} title=${`Sessions Switchyard starts on a schedule or when something new turns up, and their runs\n${said}`}
      aria-label=${`Automations, ${said}`} ...${press(onSelect)}>
      <${Signal} status=${working ? "running" : "idle"} title="" />
      <span class="name">Automations</span>
      <span class="want-slot"><${AskMark} ask=${firstAsk(asks)} /></span>
    </div>`;
}

const ago = (iso: string, now = Date.now()): string => {
  const ms = Math.max(0, now - Date.parse(iso));
  return ms < 60_000 ? "just now" : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m ago` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)}h ago` : `${Math.round(ms / 86_400_000)}d ago`;
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const QUESTION_KIND: Record<Question["kind"], string> = { ask: "", form: "Form: ", plan: "Plan to approve: ", permission: "Permission: " };

/** "hourly check paused behind your question · overdue since 3:00 PM", for the schedules an open question holds back. */
/** "Switchyard answers “Skip” at 9:30 AM if you don't", for a question that named a default. */
const fallbackLine = (f: { answer: string; deadline: number | string }) =>
  `If you don't answer by ${clock(new Date(f.deadline).toISOString())}, Switchyard answers “${choiceLabel(f.answer).label}”, the question's own default.`;
// An answer Switchyard gave at a question's deadline says so in its text (questions.ts AUTO_MARK).
const AUTO_MARK = "— no answer by ";

const heldLine = (held: { name: string; next: string }[], now = Date.now()): string => {
  const overdue = held.filter((h) => Date.parse(h.next) <= now).sort((a, b) => a.next.localeCompare(b.next));
  const names = [...new Set(held.map((h) => h.name))];
  const what = names.length === 1 ? names[0] : `${names.length} scheduled checks`;
  return `${what} paused behind your question${overdue.length ? ` · overdue since ${clock(overdue[0].next)}` : ""}`;
};

// A tray row shows only the session, the age and one line of the question; the rest is here.
const questionTip = (r: { s: Session; text: string; ts: string; fallback?: { answer: string; deadline: number | string } }) =>
  [r.s.title, r.text, `Asked ${ago(r.ts)}`,
    r.fallback && `Defaults to “${choiceLabel(r.fallback.answer).label}” at ${clock(new Date(r.fallback.deadline).toISOString())}`,
    r.s.held?.length && heldLine(r.s.held)].filter(Boolean).join("\n");

// Every request a session waits on you for, oldest first.
const questionRows = (sessions: Session[]) => sessions
  .flatMap((s) => (s.questions ?? []).map((q) => ({ s, key: `${s.id}/${q.requestId}`, text: `${QUESTION_KIND[q.kind]}${q.text}`, ts: q.ts, fallback: q.fallback })))
  .sort((a, b) => a.ts.localeCompare(b.ts));

// The questions listed under Waiting on you until they're answered, so one asked late at night is
// still there the next morning.
function QuestionTray({ sessions, shownId, onPick }: { sessions: Session[]; shownId?: string; onPick: (s: Session) => void }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60_000); return () => clearInterval(t); }, []);
  const rows = questionRows(sessions);
  if (!rows.length) return null;
  return html`
    <section class="question-tray" aria-label="Waiting on you">
      <ul>
        ${rows.map((r) => html`
          <li key=${r.key} class=${r.s.id === shownId ? "current" : ""}>
            <button class="question" aria-current=${r.s.id === shownId ? "true" : undefined} title=${questionTip(r)} aria-label=${questionTip(r).replace(/\n/g, ". ")} onClick=${() => onPick(r.s)}>
              <${Signal} status="waiting" title="" />
              <span class="question-body">
                <span class="question-head">
                  <span class="question-session">${r.s.title}</span>
                  ${r.fallback && html`<span class="question-mark">⏱</span>`}
                  ${!!r.s.held?.length && html`<span class="question-mark held-mark">⏸</span>`}
                  <span class="question-age">${ago(r.ts).replace(" ago", "")}</span>
                </span>
                <span class="question-text">${r.text}</span>
              </span>
            </button>
          </li>`)}
      </ul>

    </section>`;
}

const every = (ms: number) => ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : `${Math.round(ms / 60_000)}m`;

// A session's watches and scheduled prompts, one line each, so the header shows every check it
// has booked in one place. A watch's status is rewritten in place as the broker runs it, and the
// session only hears when it changes or fails; a prompt wakes the session every time it runs.
function ChecksStrip({ watches = [], prompts = [], live, onStopWatch, onStopPrompt }: { watches?: Watch[]; prompts?: Prompt[]; live: boolean; onStopWatch: (w: Watch) => void; onStopPrompt: (p: Prompt) => void }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const next = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return ` · next ${d.toDateString() === new Date().toDateString() ? clock(iso) : when(iso)}`;
  };
  return html`
    <ul class="watch-strip" aria-label="Scheduled checks">
      ${watches.map((w) => html`
        <li key=${w.id} class=${w.failed ? "failed" : ""} title=${`Watch: a script Switchyard runs every ${every(w.everyMs)}. The session wakes only when its output ${w.until ? `changes or matches ${w.until}` : "changes"}.`}>
          <span class="check-kind">Watch</span>
          <span class="watch-name">${w.name}</span>
          <span class="watch-status">${w.status ?? "not run yet"}</span>
          <span class="muted">every ${every(w.everyMs)}${w.checkedAt ? ` · checked ${ago(w.checkedAt)}` : ""}${w.changedAt ? ` · changed ${ago(w.changedAt)}` : ""}</span>
          <button class="ghost small" aria-label=${`Stop watch ${w.name}`} onClick=${() => onStopWatch(w)}>Stop</button>
        </li>`)}
      ${prompts.map((p) => html`
        <li key=${`p${p.id}`} title=${`Scheduled prompt (/every, /after): the session wakes and runs it each time${live ? "" : ", but only while the session is live"}.\n\n${p.text}`}>
          <span class="check-kind">Prompt</span>
          <span class="watch-status muted-text">${p.text}</span>
          <span class="muted">${p.when}${live ? next(p.next) : " · paused while parked"}</span>
          <button class="ghost small" aria-label=${`Stop scheduled prompt: ${p.text}`} onClick=${() => onStopPrompt(p)}>Stop</button>
        </li>`)}
    </ul>`;
}

const when = (iso?: string) => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

// An add-on fills the window. A pinned Page stays live as its session changes it, and answers sent
// from it go to that session. A folder's app runs walled off in its own origin, and this view makes
// its switchyard.* calls for it (next/addons.ts AppFrame). A folder with items shows them as a notice page.
function AddOnView({ addon, owner, run, onOpen, onUnpinned, onAutomations }: { addon?: AddOn; owner?: Session; run: (p: Promise<unknown>) => Promise<boolean>; onOpen: (s: Session) => void; onUnpinned: () => void; onAutomations: () => void }) {
  if (!addon) return html`<div class="empty-main muted">That add-on isn't on the bar any more.</div>`;
  const toggle = () => run(api("PATCH", `addons/${encodeURIComponent(addon.id)}`, { disabled: !addon.disabled }));
  return html`
    <div class="session addon-view">
      <header class="session-head"><${ListButton} />
        <h1 class="t">${addon.name}</h1>
        ${addon.kind === "page" && owner && html`<span class="muted">Kept up to date by <button class="link" title="Open the session" onClick=${() => onOpen(owner)}>${owner.title}</button></span>`}
        ${addon.kind !== "page" && addon.description && html`<span class="muted">${addon.description}</span>`}
        <div class="grow"></div>
        <${PopOutButton} of=${{ addonId: addon.id }} />
        ${addon.kind !== "page" && html`<button class="ghost small" aria-pressed=${!addon.disabled} title=${addon.disabled ? "Turn it back on: its scripts run again and its count comes back" : "Turn it off on this Mac: its scripts stop running, and its state is kept"} onClick=${toggle}>${addon.disabled ? "Turn on" : "Turn off"}</button>`}
        ${addon.kind === "page" && html`<button class="ghost small" title="Take it off the icon bar. The page stays with its session." onClick=${() => run(api("DELETE", `addons/${encodeURIComponent(addon.id)}`)).then((ok) => ok && onUnpinned())}>Unpin</button>`}
      </header>
      ${addon.error && html`<div class="error" role="alert">${addon.error}</div>`}
      ${addon.disabled
        ? html`<div class="empty-main addon-off">
            <div>
              <p><strong>${addon.name} is turned off on this Mac.</strong></p>
              <p class="muted">Switchyard doesn't run its script, check its count or read its items until you turn it on. Its state is kept as it is.</p>
              <p class="muted">A job outside Switchyard that writes its state still runs. If an automation does, <button class="link" onClick=${onAutomations}>pause it on the Automations page</button>.</p>
              <button onClick=${toggle}>Turn on</button>
            </div>
          </div>`
        : addon.kind === "page"
        ? addon.gone
          ? html`<div class="empty-main muted">This page is gone from its session.</div>`
          : html`<iframe class="canvas" src=${`/ui/page.html?session=${encodeURIComponent(addon.sessionId!)}&id=${encodeURIComponent(addon.instanceId!)}`} title=${addon.name} sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>`
        : addon.kind === "app"
          ? html`<${AppFrame} key=${addon.id} addon=${addon} />`
          : html`<${AddOnItems} addon=${addon} />`}
    </div>`;
}

function AddOnItems({ addon }: { addon: AddOn }) {
  const path = `addons/${encodeURIComponent(addon.id)}`;
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const [failed, setFailed] = useState("");
  const load = (fresh: boolean) => call("GET", `${path}/items${fresh ? "?fresh=1" : ""}`).then((r) => { setNotices(r.notices); setFailed(""); }, (e) => setFailed(e.message));
  useEffect(() => { void load(true); }, [addon.id]);
  useEffect(() => { if (notices) void load(false); }, [addon.count]);
  return html`
    <div class="addon-items">
      ${failed && html`<div class="error" role="alert">${failed}</div>`}
      ${!notices && !failed && html`<p class="muted">Loading…</p>`}
      ${notices && !notices.length && html`<p class="muted">Nothing to go through.</p>`}
      ${notices?.map((n) => html`
        <section class="notice-page">
          <h2>${n.title}</h2>
          <${NoticeItems} notice=${n} act=${(action: string, target?: ActTarget) => call("POST", `${path}/act`, { action, ...actBody(target) }).finally(() => load(false))}
            imageSrc=${(name: string) => `/${path}/files/${name.split("/").map(encodeURIComponent).join("/")}`} />
        </section>`)}
    </div>`;
}

function AutomationsPage({ automations, sessions, run, onOpen }: { automations: Automation[]; sessions: Record<string, Session>; run: (p: Promise<unknown>) => Promise<boolean>; onOpen: (effortId: string, sessionId: string) => void }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState<string | undefined>(undefined);
  const create = (e: Event) => {
    e.preventDefault();
    if (!text.trim()) return;
    run(api("POST", "automations", { text }).then((s: Session) => { setText(""); onOpen(s.effortId, s.id); }));
  };
  const state = (a: Automation) => {
    if (a.error) return a.error;
    if (a.problem) return a.problem;
    if (a.paused) return "Paused";
    if (a.starting) return "Starting a run…";
    if (a.blocking) return sessions[a.blocking]?.pending ? (a.goesAhead ? (a.limitReached ? `Its last run needs you · ${a.limitReached}` : `Its last run needs you; the next still starts${a.nextRunAt ? ` ${when(a.nextRunAt)}` : ""}`) : "Its last run needs you; no new run starts until it's done.") : "Running";
    if (a.retryAt) return `Couldn't start; tries again after ${when(a.retryAt)}`;
    if (a.limitReached) return a.limitReached;
    if (a.nextRunAt) return `Next ${when(a.nextRunAt)}`;
    if (a.kind === "watch" || a.kind === "github" || a.kind === "run") return a.checkedAt ? `Watching · checked ${when(a.checkedAt)}` : "Watching";
    return "";
  };
  return html`
    <div class="session">
      <header class="session-head"><${ListButton} />
        <h1 class="t">Automations</h1>
        <span class="muted">Sessions Switchyard starts on a schedule or when something new turns up</span>
      </header>
      <div class="transcript home">
        <form class="automation-new" onSubmit=${create}>
          <textarea data-1p-ignore aria-label="Describe a new automation" rows="2" placeholder="Describe a new automation, like “every Monday at 9, list my PRs that need a review”. A session sets it up." value=${text}
            onInput=${(e: any) => setText(e.target.value)} onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey) create(e); }}></textarea>
          <button type="submit" disabled=${!text.trim()}>New automation</button>
        </form>
        <div class="board">
          ${automations.length === 0 && html`<div class="muted pad">No automations yet. Describe one above, or see the Automations section of Switchyard's README.</div>`}
          ${automations.length > 0 && html`
            <table class="automations">
              ${automations.map((a) => {
                const last = a.runs[0];
                const status = a.error || a.problem ? "failed" : runStatus(last, sessions);
                const opened = open === a.id;
                return html`
                  <tr>
                    <td><${Signal} status=${a.paused ? "parked" : status} /></td>
                    <td class="title-cell">
                      <button class="link" aria-expanded=${opened} title=${a.prompt} onClick=${() => setOpen(opened ? undefined : a.id)}>${a.name}</button>
                      ${!a.error && html`<div class="muted">${a.trigger}</div>`}
                    </td>
                    <td class=${`state ${a.error || a.problem ? "problem" : "muted"}`}>${state(a)}${a.skipped && !a.error ? html`<div class="muted">${a.skipped}</div>` : ""}</td>
                    <td>${last && (last.sessionId
                      ? html`<button class="link" title=${last.reason} onClick=${() => onOpen(sessions[last.sessionId!]?.effortId ?? a.effort, last.sessionId!)}>Last run ${when(last.at)}</button>`
                      : html`<span class="problem" title=${last.error}>Failed ${when(last.at)}</span>`)}</td>
                    <td class="actions">
                      <button class="ghost small" disabled=${!!a.error || a.starting || !!a.blocking} onClick=${() => run(api("POST", `automations/${encodeURIComponent(a.id)}/run`))}>Run now</button>
                      <button class="ghost small" disabled=${!!a.error} title=${a.paused ? "Start running it again" : "Stop it running on this Mac until you resume it"} onClick=${() => run(api("PATCH", `automations/${encodeURIComponent(a.id)}`, { paused: !a.paused }))}>${a.paused ? "Resume" : "Pause"}</button>
                    </td>
                  </tr>
                  ${opened && html`
                    <tr class="automation-detail"><td></td><td colspan="4">
                      <div class="muted"><code>${tilde(a.file)}</code></div>
                      <pre>${a.prompt}</pre>
                      ${a.runs.length > 0 && html`<ul class="runs">${a.runs.map((r) => html`
                        <li><${Signal} status=${runStatus(r, sessions)} />
                          ${r.sessionId ? html`<button class="link" onClick=${() => onOpen(sessions[r.sessionId!]?.effortId ?? a.effort, r.sessionId!)}>${when(r.at)}</button>` : when(r.at)}
                          <span class="muted" title=${r.reason}> · ${r.error ? `couldn't start: ${r.error}` : r.item ?? r.reason}</span></li>`)}</ul>`}
                    </td></tr>`}`;
              })}
            </table>`}
        </div>
      </div>
    </div>`;
}

const CATEGORIES = ["plan", "build", "review", "test", "ship", "monitor", "design", "knowledge", "data", "communication"];
const KIND_LABEL: Record<string, string> = { plugin: "Plugin", "mcp-server": "MCP server", "ai-skill": "Skill" };
interface Candidate { name: string; publisher?: string; kind: string; canvas: boolean; description: string; installs?: number; icon?: string; categories: string[]; source: string }
interface Installed {
  plugins: { name: string; marketplace: string; version?: string; enabled: boolean; description?: string; managed?: boolean }[];
  mcp: { name: string; source: string; plugin?: string; enabled: boolean }[];
  skills: { name: string; description: string; dir: string }[];
}

function ExtensionsPage({ run, onOpen }: { run: (p: Promise<unknown>) => Promise<boolean>; onOpen: (effortId: string, sessionId: string) => void }) {
  const [tab, setTab] = useState<"browse" | "installed">("browse");
  const [have, setHave] = useState<Installed | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [category, setCategory] = useState("");
  const [found, setFound] = useState<{ candidates: Candidate[]; error?: string } | null>(null);
  const loadInstalled = () => api("GET", "extensions").then(setHave, (e) => { setHave({ plugins: [], mcp: [], skills: [] }); run(Promise.reject(e)); });
  useEffect(() => { loadInstalled(); }, []);
  // Searching as you type, after a pause, so each keystroke isn't a request to the catalogue.
  useEffect(() => {
    if (tab !== "browse") return;
    setFound(null);
    // An answer to an earlier search can arrive after a later one's; only the latest is shown.
    let stale = false;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ q: query, kind, category });
      api("GET", `catalog?${q}`).then((r) => { if (!stale) setFound(r); }, (e) => { if (!stale) setFound({ candidates: [], error: e.message }); });
    }, 400);
    return () => { stale = true; clearTimeout(t); };
  }, [tab, query, kind, category]);
  const add = (c: Candidate) => run(api("POST", "catalog", { candidate: c }).then((s: Session) => onOpen(s.effortId, s.id)));
  const toggle = (id: string, enabled: boolean) => run(api("POST", "extensions", { id, enabled }).then(loadInstalled));
  const tabButton = (id: "browse" | "installed", label: string) => html`<button role="tab" aria-selected=${tab === id} class=${`ghost small tab ${tab === id ? "on" : ""}`} onClick=${() => setTab(id)}>${label}</button>`;

  return html`
    <div class="session">
      <header class="session-head"><${ListButton} />
        <h1 class="t">Extensions</h1>
        <div role="tablist" class="tabs">${tabButton("browse", "Browse")}${tabButton("installed", "Installed")}</div>
        <div class="grow"></div>
        <span class="muted">Changes apply to new sessions</span>
      </header>
      <div class="transcript home">
        ${tab === "browse" && html`
          <div class="catalog-search">
            <input type="search" aria-label="Search plugins, canvases, MCP servers and skills" placeholder="Search plugins, canvases, MCP servers and skills" value=${query} onInput=${(e: any) => setQuery(e.target.value)} />
            <select aria-label="Kind" value=${kind} onChange=${(e: any) => setKind(e.target.value)}>
              <option value="">All kinds</option><option value="plugin">Plugins</option><option value="canvas">Canvases</option><option value="mcp-server">MCP servers</option><option value="ai-skill">Skills</option>
            </select>
            <select aria-label="Category" value=${category} onChange=${(e: any) => setCategory(e.target.value)}>
              <option value="">All categories</option>${CATEGORIES.map((c) => html`<option value=${c}>${c[0].toUpperCase() + c.slice(1)}</option>`)}
            </select>
          </div>
          <div class="board">
            ${!found && html`<div class="muted pad">Searching…</div>`}
            ${found?.error && html`<div class="problem pad">Couldn't search the catalogue: ${found.error}</div>`}
            ${found && !found.error && !found.candidates.length && html`<div class="muted pad">Nothing found.</div>`}
            ${found && found.candidates.length > 0 && html`
              <ul class="catalog">
                ${found.candidates.map((c) => html`
                  <li>
                    <span class="icon-blank" aria-hidden="true">${c.name[0]}${c.icon && html`<img src=${c.icon} alt="" loading="lazy" referrerpolicy="no-referrer" onError=${(e: any) => e.target.remove()} />`}</span>
                    <div class="what">
                      <div><b>${c.name}</b> <span class="tag">${c.canvas ? "Canvas" : KIND_LABEL[c.kind] ?? c.kind}</span>${c.publisher && html` <span class="muted">· ${c.publisher}</span>`}${c.installs ? html` <span class="muted">· ${c.installs.toLocaleString()} installs</span>` : ""}</div>
                      <div class="muted desc" title=${c.description}>${c.description}</div>
                      <div class="muted src" title=${c.source}>${c.source}</div>
                    </div>
                    ${c.source
                      ? html`<button class="ghost small" title="Start a session that adds it to your setup" onClick=${() => add(c)}>Add</button>`
                      : html`<span class="muted small-text" title="The catalogue gives no source for this one, so there's nothing safe to install from">No source</span>`}
                  </li>`)}
              </ul>`}
          </div>`}
        ${tab === "installed" && html`
          ${!have && html`<div class="muted pad">Loading…</div>`}
          ${have && html`
            <div class="board">
              <div class="board-head"><b>Plugins</b><span class="muted">Canvases come with plugins. Switchyard's own Choices canvas is always there.</span></div>
              ${have.plugins.length ? html`<table>${have.plugins.map((p) => html`
                <tr><td class="title-cell" title=${p.description ?? ""}><b>${p.name}</b> <span class="muted">${p.marketplace}${p.version ? ` · ${p.version}` : ""}</span></td>
                  <td class="actions"><label class="check" title=${p.managed ? "Set by your organisation" : "On for new sessions"}><input type="checkbox" checked=${p.enabled} disabled=${p.managed} aria-label=${`${p.name} on`} onChange=${(e: any) => toggle(p.marketplace ? `${p.name}@${p.marketplace}` : p.name, e.target.checked)} /> On</label></td></tr>`)}</table>`
                : html`<div class="muted pad">None installed.</div>`}
            </div>
            <div class="board">
              <div class="board-head"><b>MCP servers</b></div>
              ${have.mcp.length ? html`<table>${have.mcp.map((m) => html`
                <tr><td class="title-cell"><b>${m.name}</b> <span class="muted">${m.plugin ? `from ${m.plugin}` : m.source}</span></td><td class="muted">${m.enabled ? "on" : "off"}</td></tr>`)}</table>`
                : html`<div class="muted pad">None configured.</div>`}
            </div>
            <div class="board">
              <div class="board-head"><b>Skills</b></div>
              ${have.skills.length ? html`<table>${have.skills.map((k) => html`
                <tr><td class="title-cell" title=${`${k.description}\n${tilde(k.dir)}`}><b>${k.name}</b> <span class="muted">${k.description}</span></td></tr>`)}</table>`
                : html`<div class="muted pad">None.</div>`}
            </div>`}`}
      </div>
    </div>`;
}

function ExternalRow({ x, selected, onSelect }: { x: External; selected?: string; onSelect: (id: string) => void }) {
  const state = x.live ? `${x.status} · pid ${x.pid}${x.processMB ? ` · ${gb(x.processMB)}${(x.sessionsInProcess ?? 1) > 1 ? ` shared by ${x.sessionsInProcess}` : ""}` : ""}` : "closed · can move into switchyard";
  return html`
    <div class=${`sess external ${x.id === selected ? "sel" : ""}`} aria-current=${x.id === selected ? "true" : undefined} ...${press(() => onSelect(x.id))} title=${`${x.title}\n${state}\n${x.cwd}`} aria-label=${`${x.title}, ${state}`}>
      <${Signal} status=${x.live ? doing(x) : "parked"} title="" />
      <span class="tag" title=${x.background ? "Running with no terminal, like a scheduled copilot -p job" : "Open in a terminal"}>${x.background ? "job" : "terminal"}</span>
      <span class="title">${x.title}</span>
      ${x.live && html`<${AskMark} ask=${ask(x)} />`}
    </div>`;
}

function EffortHome({ effort, decisionsRev, tally, sessions, topics, run, onNote, onCreated }: { effort: Effort; decisionsRev: number; tally?: Tally; sessions: Session[]; topics: Session[]; run: (p: Promise<unknown>) => Promise<boolean>; onNote: (text: string) => void; onCreated: (id: string) => void }) {
  // A goal or area talks through its lead: a message here goes to it, starting one when there's none.
  const toLead = keepsGoals(effort);
  const [board, setBoard] = useState<LinkInfo[] | null>(null);
  const [linking, setLinking] = useState("");
  // Docs and threads have their own card; the board tracks issues and PRs.
  const load = (fresh = false) => api("GET", `efforts/${effort.id}/board${fresh ? "?fresh" : ""}`).then((r) => setBoard(r.links.filter((l: LinkInfo) => isWorkItem(l.url))), () => setBoard([]));
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [effort.id, effort.links.join()]);
  const patch = (p: Partial<Effort>) => run(api("PATCH", `efforts/${effort.id}`, p));
  const waiting = sessions.filter((s) => s.pending || s.status === "waiting").length;
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  // The "Merge when ready" session for a PR, while it's still in the list.
  const merger = (url: string): Session | undefined => byId[effort.merging?.[url] ?? ""];
  const mergeable = (b: LinkInfo) => b.kind === "pr" && b.mine && b.state === "OPEN" && !b.done;
  const linkRow = (b: LinkInfo) => {
    const m = merger(b.url), lane: Lane = linkLane(b, m);
    const merging = m && (watchingPr(m) || (sessionLane(m) !== "open" && sessionLane(m) !== "done"));
    const watch = m?.prWatch?.url === b.url ? watchLabel(m.prWatch) : undefined;
    return html`
      <tr class=${b.done ? "done" : ""}>
        <td><${Signal} status=${b.error ? "failed" : b.done ? "parked" : lane === "needs" ? "waiting" : lane === "working" ? "running" : "idle"} /></td>
        <td><a href=${b.url} target="_blank">${shortLink(b.url)}</a></td>
        <td class="title-cell">${b.title ?? b.error ?? ""}</td>
        <td class="muted">${b.kind === "pr" ? [b.draft ? "draft" : b.state?.toLowerCase(), b.checks && b.checks !== "none" ? `checks ${b.checks}` : "", b.review?.toLowerCase().replace("_", " ")].filter(Boolean).join(" · ") : b.state?.toLowerCase()}</td>
        <td class="next">${merging
          ? html`<button class="link merging" title=${["Open the session merging this PR", watch && m.prWatch?.summary && `Copilot's PR watcher: ${m.prWatch.summary}`].filter(Boolean).join("\n")} onClick=${() => onCreated(m.id)}>${sessionLane(m) === "needs" ? "Merging · needs you" : watch ? `Merging · ${watch}` : "Merging…"}</button>`
          : b.next}</td>
        <td class="act">${mergeable(b) && !merging && html`<button class="small" title="Start a session that fixes checks, conflicts and review comments, waits for approval and merges this PR. Pressing this is your go-ahead to merge it." onClick=${() => run(api("POST", `efforts/${effort.id}/merge`, { url: b.url }))}>Merge when ready</button>`}</td>
        <td><button class="ghost small" title="Unlink" aria-label=${`Unlink ${shortLink(b.url)}`} onClick=${() => patch({ links: effort.links.filter((l) => l !== b.url) })}>×</button></td>
      </tr>`;
  };
  const sessionRow = (s: Session) => html`
    <tr class=${sessionLane(s) === "done" ? "done" : ""}>
      <td><${Signal} status=${s.pending ? "waiting" : s.status} /></td>
      <td class="muted">session</td>
      <td class="title-cell"><button class=${`link ${s.unread ? "unread" : ""}`} onClick=${() => onCreated(s.id)}>${s.title}</button></td>
      <td class="muted">${s.parentId ? "started by another session" : ""}</td>
      <td class="next">${s.pending ? "needs you" : s.status === "failed" ? "failed" : s.resultWaiting && !s.quiet ? "result waiting" : s.status === "running" || s.status === "starting" ? s.intent ?? "working" : s.status === "recovering" ? "recovering" : s.unread ? "finished, unread" : s.live ? "idle" : "parked"}</td>
      <td></td><td></td>
    </tr>`;
  // Archiving first asks which of the effort's worktrees could go.
  const [archiving, setArchiving] = useState<Cleanup[] | "checking" | null>(null);
  // The button is disabled while it checks, which drops its focus, so remember it first.
  const archiveFrom = useRef<HTMLElement | null>(null);
  const archive = () => patch({ archivedAt: new Date().toISOString() } as any);
  const startArchive = async () => {
    archiveFrom.current = document.activeElement as HTMLElement | null;
    setArchiving("checking");
    setArchiving(await api("GET", `efforts/${effort.id}/cleanup`).then((r) => r.candidates as Cleanup[], () => []));
  };
  const finishArchive = async (choice: "remove" | "archive" | null) => {
    const found = Array.isArray(archiving) ? archiving : [];
    setArchiving(null);
    if (!choice || !await archive() || choice !== "remove") return;
    const paths = found.filter((c) => c.action === "remove").map((c) => c.path);
    run(api("POST", `efforts/${effort.id}/cleanup`, { paths }).then((r: { removed: Cleanup[]; kept: Cleanup[] }) => onNote(cleanupSummary(effort.name, r.removed, r.kept))));
  };

  return html`
    <div class="session">
      <header class="session-head"><${ListButton} />
        <h1 class="t">${effort.name}</h1>
        <span class="muted path"><code>${effort.dir.replace(/^\/Users\/[^/]+/, "~")}</code></span>
        <div class="grow"></div>
        <${PopOutButton} of=${{ effortId: effort.id }} />
        <button class="ghost small" title="A link that opens this effort in its Switchyard window" onClick=${() => copyLink(effortLink(location.origin, effort.id)).catch(() => {})}>Copy link</button>
        <button class="ghost small" onClick=${async () => { const n = await askText({ title: "Effort name", value: effort.name, ok: "Rename" }); if (n) patch({ name: n }); }}>Rename</button>
        ${!effort.scratch && html`<button class="ghost small" title="Hide this effort, park its sessions, and offer to remove worktrees whose PRs are done" disabled=${!!archiving} onClick=${startArchive}>${archiving === "checking" ? "Checking worktrees…" : "Archive"}</button>`}
      </header>
      ${Array.isArray(archiving) && html`<${ArchiveDialog} name=${effort.name} found=${archiving} opener=${archiveFrom.current} onDone=${finishArchive} />`}
      <div class="transcript home">
        ${keepsGoals(effort) && (effort.area
          ? html`<${AreaCard} sessions=${topics} patch=${patch} onOpen=${onCreated} />`
          : html`<${GoalCard} effort=${effort} sessions=${sessions} patch=${patch} onOpen=${onCreated} />`)}
        ${(keepsGoals(effort) || effort.links.some((l) => !isWorkItem(l))) && html`<${DocsCard} effort=${effort} sessions=${sessions} run=${run} patch=${patch} onOpen=${onCreated} />`}
        <div class="stats">
          <div><b>${sessions.length}</b><span>sessions</span></div>
          <div><b>${waiting}</b><span>need you</span></div>
          <div title="Time sessions spent waiting on you"><b>${mins(tally?.waitMs ?? 0)}</b><span>waiting on you</span></div>
        </div>
        <div class="board">
          <div class="board-head"><b>Issues, pull requests and sessions</b><button class="ghost small" onClick=${() => load(true)}>Refresh</button></div>
          ${board === null && html`<div class="muted pad">Loading…</div>`}
          ${board?.length === 0 && !sessions.length && html`<div class="muted pad">Nothing linked yet. PRs a session opens are linked automatically.</div>`}
          ${LANES.map(([lane, label]) => {
            const links = (board ?? []).filter((b) => linkLane(b, merger(b.url)) === lane);
            const own = sessions.filter((s) => sessionLane(s) === lane);
            const n = links.length + own.length;
            if (!n) return null;
            const rows = html`<table>
              ${links.map((b) => linkRow(b))}
              ${own.map((s) => sessionRow(s))}
            </table>`;
            return lane === "done" && n > 3
              ? html`<details class="lane done-lane"><summary class="lane-head">${label} <span class="count">${n}</span></summary>${rows}</details>`
              : html`<section class=${`lane lane-${lane}`} aria-label=${label}><h3 class="lane-head">${label} <span class="count">${n}</span></h3>${rows}</section>`;
          })}
          <form class="link-form" onSubmit=${(e: Event) => { e.preventDefault(); const urls = linking.split(/\s+/).filter(isUrl); if (urls.length) patch({ links: [...new Set([...effort.links, ...urls])] }); setLinking(""); }}>
            <input aria-label="Link an issue or PR" placeholder="Link an issue or PR (paste URLs)" value=${linking} onInput=${(e: any) => setLinking(e.target.value)} />
          </form>
        </div>
        ${keepsGoals(effort) && html`<${DecisionLog} effort=${effort} rev=${decisionsRev} sessions=${sessions} run=${run} onOpen=${onCreated} />`}
      </div>
      <${Composer} effortId=${effort.id} busy=${false} remember=${true} placeholder=${toLead ? `Message ${effort.name}: its lead picks this up. Type / for commands.${TOUCH ? "" : " ⌘I jumps here."}` : `New session in ${effort.name}: what should it do? Type / for commands.${TOUCH ? "" : " ⌘I jumps here."}`}
        onSend=${(m: Outgoing_) => run(toLead
          ? api("POST", `efforts/${effort.id}/lead`, { prompt: m.prompt, images: m.images, agentMode: m.agentMode }).then((s: any) => onCreated(s.id))
          : api("POST", `efforts/${effort.id}/sessions`, { prompt: m.prompt, images: m.images, agentMode: m.agentMode, ...m.choice }).then((s: any) => onCreated(s.id)))}
        onCommand=${async (name: string, input: string, agentMode: string, choice: Choice) => {
          // Commands that need no session (like /restart) answer without one; the rest start it.
          const r = await api("POST", `efforts/${effort.id}/sessions`, { command: { name, input }, agentMode, ...choice });
          if (!r.id) return r.result;
          const shown = shownResult(r.result);
          if (shown) handedResults.set(r.id, shown);
          if (r.result?.prefill) drafts.set(r.id, r.result.prefill);
          onCreated(r.id);
          return { kind: "sent" };
        }} />
    </div>`;
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The effort's docs and threads: Slack threads, Notebook docs and other links to find again, oldest first. */
function DocsCard({ effort, sessions, run, patch, onOpen }: { effort: Effort; sessions: Session[]; run: (p: Promise<unknown>) => Promise<boolean>; patch: (p: Partial<Effort>) => Promise<boolean>; onOpen: (id: string) => void }) {
  const [draft, setDraft] = useState("");
  const docs = effort.links.filter((l) => !isWorkItem(l));
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const keep = (url: string, title?: string) => run(api("POST", `efforts/${effort.id}/links`, { url, ...(title ? { title } : {}) }));
  const add = async (e: Event) => {
    e.preventDefault();
    const { urls, title } = parseDocInput(draft);
    if (!urls.length) return;
    for (const url of urls) if (!await keep(url, title)) return;
    setDraft("");
  };
  return html`
    <div class="board docs">
      <div class="board-head"><b>Docs and threads</b><span class="muted">Slack threads and Notebook docs you share in a session here land on their own.</span></div>
      ${!docs.length && html`<div class="muted pad">None yet.</div>`}
      ${!!docs.length && html`<table>${docs.map((url) => {
        const note = effort.linkNotes?.[url], label = docLabel(url), from = note?.sessionId && byId[note.sessionId];
        const title = note?.title || label.title;
        return html`<tr key=${url}>
          <td><span class="tag">${label.site}</span></td>
          <td class="title-cell"><a href=${url} target="_blank" title=${url}>${title}</a>${from && html` <button class="link muted from" title="The session it was shared in" onClick=${() => onOpen(from.id)}>${from.title}</button>`}</td>
          <td class="muted">${note?.at ? shortDate(note.at) : ""}</td>
          <td><button class="ghost small" title="Rename" aria-label=${`Rename ${title}`} onClick=${async () => { const n = await askText({ title: "Name", value: title, ok: "Rename" }); if (n) keep(url, n); }}>✎</button></td>
          <td><button class="ghost small" title="Unlink" aria-label=${`Unlink ${title}`} onClick=${() => patch({ links: effort.links.filter((l) => l !== url) })}>×</button></td>
        </tr>`;
      })}</table>`}
      <form class="link-form" onSubmit=${add}>
        <input aria-label="Add a doc or thread" placeholder="Paste a Slack thread, Notebook or doc link, then a name if you like" value=${draft} onInput=${(e: any) => setDraft(e.target.value)} />
      </form>
    </div>`;
}

/** The effort's goal: what it's for and when it's done. Every session in the effort is told it. */
function GoalCard({ effort, sessions, patch, onOpen }: { effort: Effort; sessions: Session[]; patch: (p: any) => Promise<boolean>; onOpen: (id: string) => void }) {
  const goal = effort.goal;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(""), [doneWhen, setDoneWhen] = useState(""), [why, setWhy] = useState("");
  const edit = () => { setText(goal?.text ?? ""); setDoneWhen(goal?.doneWhen ?? ""); setWhy(""); setEditing(true); };
  const setStatus = (status: Goal["status"]) => patch({ goal: { status } });
  const setter = goal?.sessionId && sessions.find((s) => s.id === goal.sessionId);
  if (editing) return html`
    <form class="board goal-card" onSubmit=${async (e: Event) => { e.preventDefault(); if (text.trim() && await patch({ goal: { text, doneWhen, why } })) setEditing(false); }}>
      <div class="board-head"><b>Goal</b></div>
      <label class="goal-field"><span>What the effort is for</span><textarea data-1p-ignore rows="2" value=${text} onInput=${(e: any) => setText(e.target.value)} placeholder="The outcome you want, in a sentence or two" /></label>
      <label class="goal-field"><span>Done when</span><textarea data-1p-ignore rows="2" value=${doneWhen} onInput=${(e: any) => setDoneWhen(e.target.value)} placeholder="What has to be true, concrete enough for an agent to check" /></label>
      ${goal && html`<label class="goal-field"><span>Why it changed</span><input value=${why} onInput=${(e: any) => setWhy(e.target.value)} placeholder="Recorded with the change as a decision" /></label>`}
      <div class="goal-actions"><button type="submit" class="small" disabled=${!text.trim()}>Save</button><button type="button" class="ghost small" onClick=${() => setEditing(false)}>Cancel</button></div>
    </form>`;
  if (!goal) return html`
    <div class="board goal-card empty">
      <div class="board-head"><b>Goal</b><span class="goal-actions"><button class="ghost small" title="A long-lived effort with many topics, like a NAS: no goal, and each session sees only the decisions from its own thread" onClick=${() => patch({ area: true })}>Make it an area</button><button class="small" onClick=${edit}>Set goal</button></span></div>
      <div class="muted">No goal yet. The next session here sets one from your request, or set it now. Sessions in the effort are told the goal and work toward it.</div>
    </div>`;
  return html`
    <div class=${`board goal-card goal-${goal.status}`}>
      <div class="board-head">
        <b>Goal ${goal.status !== "active" && html`<span class="goal-status">${goal.status}</span>`}</b>
        <span class="goal-actions">
          ${goal.status === "active"
            ? html`<button class="ghost small" title="Every session here is told the goal is met" onClick=${() => setStatus("met")}>Mark met</button><button class="ghost small" onClick=${() => setStatus("dropped")}>Drop</button>`
            : html`<button class="ghost small" onClick=${() => setStatus("active")}>Reopen</button>`}
          <button class="ghost small" onClick=${edit}>Edit</button>
        </span>
      </div>
      <div class="goal-text">${goal.text}</div>
      ${goal.doneWhen && html`<div class="goal-done"><span class="muted">Done when</span> ${goal.doneWhen}</div>`}
      ${!!goal.steps?.length && html`<ul class="goal-steps" aria-label="Steps">${goal.steps.map((step, i) => html`<li key=${i}><label class=${step.done ? "done" : ""}><input type="checkbox" checked=${step.done} onChange=${() => patch({ goal: { steps: goal.steps!.map((x, j) => j === i ? { ...x, done: !x.done } : x) } })} /> ${step.text}</label></li>`)}</ul>`}
      <div class="muted goal-meta">${setter ? html`Set by <button class="link" onClick=${() => onOpen(setter.id)}>${setter.title}</button>` : goal.sessionId ? "Set by a session" : "Set by you"} · ${shortDate(goal.updatedAt)}${goal.status === "met" ? " · Archive the effort once nothing else is left" : ""}</div>
    </div>`;
}

const AREA_TOPICS = 6;

/** An area's home shows what it's been used for lately, closed sessions included, where an effort shows its goal. */
function AreaCard({ sessions, patch, onOpen }: { sessions: Session[]; patch: (p: any) => Promise<boolean>; onOpen: (id: string) => void }) {
  const recent = [...sessions].sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt)).slice(0, AREA_TOPICS);
  return html`
    <div class="board goal-card area-card">
      <div class="board-head"><b>Area</b><button class="ghost small" title="Turn it into an effort with one goal that every session works toward" onClick=${() => patch({ area: false })}>Give it a goal</button></div>
      <div class="muted">A long-lived place for many topics, so it has no goal. Each session sees the decisions from its own thread and the area-wide ones. Bounded work started here moves into a goal of its own, listed under this area in the sidebar.</div>
      ${!!recent.length && html`<div class="area-topics"><span class="muted">Recent topics</span>
        <ul>${recent.map((s) => html`<li key=${s.id}><button class=${`link ${s.unread ? "unread" : ""}`} title=${s.title} onClick=${() => onOpen(s.id)}>${s.title}</button><span class="muted"> · ${shortDate(s.lastActiveAt)}${s.closedAt ? " · closed" : ""}</span></li>`)}</ul>
      </div>`}
    </div>`;
}

const DECISION_KIND: Record<Decision["kind"], string> = { answer: "answer", plan: "plan", goal: "goal", recorded: "recorded" };
const DECISIONS_SHOWN = 8;

/** Everything settled in the effort, newest first. Sessions here follow them instead of asking again. */
function DecisionLog({ effort, rev, sessions, run, onOpen }: { effort: Effort; rev: number; sessions: Session[]; run: (p: Promise<unknown>) => Promise<boolean>; onOpen: (id: string) => void }) {
  const [decisions, setDecisions] = useState<Decision[] | null>(null);
  const [all, setAll] = useState(false);
  const [draft, setDraft] = useState("");
  useEffect(() => { api("GET", `efforts/${effort.id}/decisions`).then((r) => setDecisions(r.decisions), () => setDecisions([])); }, [effort.id, rev]);
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const shown = all ? decisions ?? [] : (decisions ?? []).slice(0, DECISIONS_SHOWN);
  return html`
    <div class="board decisions">
      <div class="board-head"><b>Decisions</b><span class="muted">${effort.area
        ? "Each session follows the ones from its own thread and the area-wide ones. Your answers to their questions land here on their own."
        : "Sessions here follow these instead of asking again. Your answers to their questions land here on their own."}</span></div>
      ${decisions === null && html`<div class="muted pad">Loading…</div>`}
      ${decisions?.length === 0 && html`<div class="muted pad">Nothing decided yet.</div>`}
      ${!!shown.length && html`<ul class="decision-list">
        ${shown.map((d) => {
          const s = d.sessionId && byId[d.sessionId];
          const wide = !!effort.area && (d.areaWide || !d.sessionId);
          return html`<li key=${d.id}>
            <span class="muted when">${shortDate(d.at)}</span>
            <span class=${`kind kind-${d.kind}`} title=${d.by === "agent" ? "Recorded by a session, not by you. Sessions are told to check with you if it looks out of place." : undefined}>${d.by === "agent" && d.kind === "recorded" ? "by session" : DECISION_KIND[d.kind]}</span>
            <div class="what">
              ${d.question && html`<div class="muted question" title=${d.question}>${d.question}</div>`}
              <div>${d.text}</div>
              ${d.why && html`<div class="muted why">${d.why}</div>`}
              ${s && html`<button class="link muted from" onClick=${() => onOpen(s.id)}>${s.title}</button>`}
            </div>
            ${effort.area && (d.sessionId
              ? html`<button class=${`ghost small scope ${wide ? "wide" : ""}`} aria-pressed=${wide ? "true" : "false"} title=${wide ? "Every session in the area follows this. Click to keep it to its own thread." : "Only sessions in its own thread follow this. Click to show it to every session in the area."} onClick=${() => run(api("PATCH", `efforts/${effort.id}/decisions?id=${encodeURIComponent(d.id)}`, { areaWide: !wide }))}>Area-wide</button>`
              : html`<span class="scope wide" title="You recorded it here, so every session in the area follows it">Area-wide</span>`)}
            <button class="ghost small" title="Not a decision: take it out, so sessions stop following it" aria-label="Remove this decision" onClick=${() => run(api("DELETE", `efforts/${effort.id}/decisions?id=${encodeURIComponent(d.id)}`))}>×</button>
          </li>`;
        })}
      </ul>`}
      ${(decisions?.length ?? 0) > DECISIONS_SHOWN && html`<button class="ghost small" onClick=${() => setAll(!all)}>${all ? "Show fewer" : `Show all ${decisions!.length}`}</button>`}
      <form class="link-form" onSubmit=${async (e: Event) => { e.preventDefault(); if (draft.trim() && await run(api("POST", `efforts/${effort.id}/decisions`, { text: draft }))) setDraft(""); }}>
        <input aria-label="Record a decision" placeholder=${effort.area ? "Record a decision every session in this area should follow" : "Record a decision every session here should follow"} value=${draft} onInput=${(e: any) => setDraft(e.target.value)} />
      </form>
    </div>`;
}

const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function cleanupSummary(name: string, removed: Cleanup[], kept: Cleanup[]): string {
  const branchesLeft = removed.filter((c) => c.reason);
  return [
    `Archived ${name}${removed.length ? ` and removed ${plural(removed.length, "worktree")}: ${removed.map((c) => tilde(c.path)).join(", ")}` : ""}.`,
    branchesLeft.length ? `Kept ${branchesLeft.map((c) => c.branch).join(", ")}: git wouldn't delete the branch.` : "",
    kept.length ? `Kept ${kept.map((c) => `${tilde(c.path)} (${c.reason})`).join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

function ArchiveDialog({ name, found, opener, onDone }: { name: string; found: Cleanup[]; opener: HTMLElement | null; onDone: (choice: "remove" | "archive" | null) => void }) {
  const remove = found.filter((c) => c.action === "remove"), keep = found.filter((c) => c.action === "keep");
  const row = (c: Cleanup, detail: string) => html`<li><code>${tilde(c.path)}</code><span class="muted">${c.repo} · ${c.pr ? html`<a href=${c.url} target="_blank">#${c.pr}</a>` : "no PR"} · ${detail}</span></li>`;
  return html`
    <${DialogBox} titleId="archive-title" className="archive" opener=${opener} onCancel=${() => onDone(null)}>
        <header><h2 id="archive-title">Archive ${name}?</h2></header>
        ${remove.length > 0
          ? html`
            <p class="muted">Its sessions are parked and can still be resumed. These worktrees' PRs are done and their work is on GitHub, so they can be removed along with their local branches:</p>
            <ul class="worktrees">${remove.map((c) => row(c, c.prState === "MERGED" ? "merged" : "closed"))}</ul>`
          : html`<p class="muted">Its sessions are parked and can still be resumed. Nothing is deleted.</p>`}
        ${keep.length > 0 && html`
          <p class="muted">These worktrees stay:</p>
          <ul class="worktrees">${keep.map((c) => row(c, c.reason ?? "kept"))}</ul>`}
        <div class="actions">
          <button onClick=${() => onDone(null)}>Cancel</button>
          ${remove.length > 0
            ? html`
              <button onClick=${() => onDone("archive")}>Archive only</button>
              <button class="primary" onClick=${() => onDone("remove")}>Archive and remove ${plural(remove.length, "worktree")}</button>`
            : html`<button class="primary" onClick=${() => onDone("archive")}>Archive</button>`}
        </div>
    <//>`;
}

const NEWEST_FIRST = 30;

type Follow = ReturnType<typeof useFollow>;

// Keeps a transcript on its newest line while you're at the bottom, whatever made it taller: a
// streamed token, a question card, an image loading, a narrower window or a taller message box.
// Scrolling up stops it until you come back down. `away` says you're up there, and `fresh` that
// output has landed since, for the jump button.
function useFollow() {
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const jump = useRef(() => {});
  const goTo = useRef((_target: Element) => {});
  useEffect(() => {
    const el = scroller.current, inner = body.current;
    if (!el || !inner) return;
    let following = true, lastTop = el.scrollTop, lastHeight = 0;
    let scrolledAt = -Infinity, held = false;
    let toggled: Element | undefined, toggledAt = -Infinity, openedAway = false;
    const gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    // While following, the browser's scroll anchoring has to be off. When the oldest rows drop off
    // the top of a long thread, anchoring moves scrollTop up to keep the visible text still, and
    // that would look like scrolling up. Once you've scrolled away, it keeps your place.
    const set = (on: boolean) => {
      following = on;
      openedAway = false;
      el.style.overflowAnchor = on ? "none" : "";
      setAway(!on);
      if (on) setFresh(false);
    };
    el.style.overflowAnchor = "none";
    const toBottom = () => { el.scrollTop = el.scrollHeight; lastTop = el.scrollTop; };
    jump.current = () => { set(true); toBottom(); };
    goTo.current = (target: Element) => {
      set(false);
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
      lastTop = el.scrollTop;
    };
    const scrolled = () => {
      const yours = held || performance.now() - scrolledAt < 600;
      const on = followAfterScroll(following, el.scrollTop, lastTop, gap(), yours);
      if (on !== following) set(on);
      else if (yours && el.scrollTop !== lastTop) openedAway = false;
      lastTop = el.scrollTop;
    };
    const scrolling = () => { scrolledAt = performance.now(); };
    // A held pointer covers dragging the scrollbar and selecting text past the edge.
    const press = (e: Event) => { held = true; touch(e); };
    const release = () => { held = false; };
    const key = (e: KeyboardEvent) => {
      if (scrollKey(e.key, e.target as Element)) scrolling();
      touch(e);
    };
    // Opening a tool's output or a thought makes the thread taller right where you clicked. Other
    // buttons, like a question's choices, don't count: what lands after them is the reply.
    const touch = (e: Event) => {
      const hit = (e.target as Element).closest?.("summary, [aria-expanded]");
      if (hit) { toggled = hit; toggledAt = performance.now(); }
    };
    const resized = () => {
      const taller = inner.offsetHeight > lastHeight;
      lastHeight = inner.offsetHeight;
      const opened = performance.now() - toggledAt < 400 && toggled?.isConnected;
      // Something you opened or closed keeps following while it and the end of the thread fit on
      // screen together. When they don't, following stops so you aren't thrown past what you
      // opened, and closing it again starts following once they fit.
      if (opened && (following || openedAway)) {
        if (toggled!.getBoundingClientRect().top - gap() >= el.getBoundingClientRect().top) {
          if (!following) set(true);
          toBottom();
        } else if (following) {
          set(false);
          openedAway = true;
        }
      } else if (!following) {
        if (taller && !opened) setFresh(true);
      } else toBottom();
    };
    const watch = new ResizeObserver(resized);
    watch.observe(el);
    watch.observe(inner);
    el.addEventListener("scroll", scrolled, { passive: true });
    el.addEventListener("wheel", scrolling, { passive: true });
    el.addEventListener("touchmove", scrolling, { passive: true });
    el.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    el.addEventListener("keydown", key);
    return () => {
      watch.disconnect();
      el.removeEventListener("scroll", scrolled);
      el.removeEventListener("wheel", scrolling);
      el.removeEventListener("touchmove", scrolling);
      el.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      el.removeEventListener("keydown", key);
    };
  }, []);
  // A reload starts every thread at its end, so one you've scrolled back through holds off an update.
  const self = useRef({});
  useEffect(() => { hold(self.current, away, "the thread is scrolled back from its end"); return () => hold(self.current, false); }, [away]);
  // goTo stops following and puts a row at the top, as scrolling up to it yourself would.
  return { scroller, body, away, fresh, jump: () => jump.current(), goTo: (target: Element) => goTo.current(target) };
}

// Ticks sit where each of your messages is in the thread, so they're measured from the page.
function Timeline({ follow, items }: { follow: Follow; items: Item[] }) {
  const marks = useMemo(() => prompts(items), [items]);
  const [tops, setTops] = useState<Record<string, number>>({});
  const [current, setCurrent] = useState<number | undefined>(undefined);
  const [shown, setShown] = useState<number | undefined>(undefined);
  const [dense, setDense] = useState(false);
  const rail = useRef<HTMLElement>(null);
  const band = useRef<HTMLDivElement>(null);
  const rowOf = (id: string) => follow.body.current?.querySelector(`[data-item="${CSS.escape(id)}"]`);
  useEffect(() => {
    const inner = follow.body.current;
    if (!inner || !marks.length) return;
    const measure = () => {
      const top = inner.getBoundingClientRect().top, height = inner.scrollHeight || 1;
      const next: Record<string, number> = {};
      for (const m of marks) {
        const row = rowOf(m.id);
        if (row) next[m.id] = (row.getBoundingClientRect().top - top) / height;
      }
      setTops(next);
      setDense(crowded(Object.values(next), rail.current?.clientHeight ?? 0));
      place();
    };
    // Moved by hand rather than through state, so scrolling doesn't re-render the timeline.
    const place = () => {
      const view = follow.scroller.current, el = band.current;
      if (!view || !el) return;
      const shown = onScreen(view.getBoundingClientRect().top - inner.getBoundingClientRect().top, view.clientHeight, inner.scrollHeight);
      el.hidden = !shown;
      if (shown) Object.assign(el.style, { top: `${(shown.top * 100).toFixed(2)}%`, height: `${(shown.height * 100).toFixed(2)}%` });
    };
    measure();
    const view = follow.scroller.current;
    const watch = new ResizeObserver(measure);
    watch.observe(inner);
    if (view) watch.observe(view);
    view?.addEventListener("scroll", place, { passive: true });
    return () => { watch.disconnect(); view?.removeEventListener("scroll", place); };
  }, [marks]);
  if (!marks.length) return null;
  const at = current ?? marks.length - 1;
  const open = (i: number) => {
    setCurrent(i);
    const row = rowOf(marks[i].id);
    if (row) follow.goTo(row);
  };
  const keys = (e: KeyboardEvent) => {
    const next = stepTick(at, e.key, marks.length);
    if (next === undefined) return;
    e.preventDefault();
    setCurrent(next);
    setShown(next);
    rail.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return html`
    <nav class=${`timeline ${dense ? "dense" : ""}`} ref=${rail} aria-label="Your messages in this thread" onKeyDown=${keys} onMouseLeave=${() => setShown(undefined)}>
      <div class="here" ref=${band} hidden aria-hidden="true"></div>
      ${marks.map((m, i) => tops[m.id] === undefined ? null : html`
        <button class=${`tick ${i === at && current !== undefined ? "on" : ""}`} style=${`top:${(tops[m.id] * 100).toFixed(2)}%`} tabIndex=${i === at ? 0 : -1}
          aria-label=${`Message ${i + 1} of ${marks.length}: ${m.preview}`} onClick=${() => open(i)}
          onMouseEnter=${() => setShown(i)} onFocus=${() => setShown(i)} onBlur=${() => setShown(undefined)}></button>`)}
      ${shown !== undefined && tops[marks[shown]?.id] !== undefined && html`<div class="timeline-preview" aria-hidden="true" style=${`top:${(tops[marks[shown].id] * 100).toFixed(2)}%`}>${marks[shown].preview}</div>`}
    </nav>`;
}

function JumpToLatest({ follow, busy }: { follow: Follow; busy?: boolean }) {
  if (!follow.away) return null;
  const label = follow.fresh ? "New output" : busy ? "Still working" : "";
  return html`
    <div class="jump-dock">
      <button class=${`jump ${follow.fresh ? "fresh" : ""}`} onClick=${follow.jump} title="Jump to the latest" aria-label=${`Jump to the latest${label ? ` (${label.toLowerCase()})` : ""}`}>
        ${busy && html`<span class="working" aria-hidden="true"><span></span><span></span><span></span></span>`}
        ${label && html`<span>${label}</span>`}
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>`;
}

function SessionView({ session, detail, efforts, run, onOpen, onClose }: { session: Session; detail?: Detail; efforts: Effort[]; run: (p: Promise<unknown>) => Promise<unknown>; onOpen: (s: Session) => void; onClose: (id: string) => void }) {
  const follow = useFollow();
  const phone = useMedia("(max-width: 600px)");
  const items = detail?.items ?? [];
  // A long thread draws its newest rows first and the rest just after that frame, so the end of
  // it, which is what you open it for, shows sooner.
  const [whole, setWhole] = useState(false);
  // Messages shown before the broker confirms them, so sending feels instant. Each goes once the
  // transcript or the outbox has it (or soon after the broker accepts it, as a fallback).
  // `before` holds the user messages already shown at send time, by id: a long transcript is capped
  // and drops its oldest rows, so its length can't tell what's new.
  const [sending, setSending] = useState<{ key: number; text: string; delivery: "now" | "next" | "after"; before: Set<string> }[]>([]);
  useEffect(() => {
    if (!sending.length) return;
    const same = (a = "", b = "") => a.trim().slice(0, 80) === b.trim().slice(0, 80);
    const arrived = (s: (typeof sending)[number]) =>
      items.some((i) => i.kind === "user" && !s.before.has(i.id) && same(i.text, s.text)) || (session.outbox ?? []).some((o) => same(o.text, s.text));
    const left = sending.filter((s) => !arrived(s));
    if (left.length !== sending.length) setSending(left);
  }, [items, session.outbox]);
  const send = async (m: Outgoing_) => {
    const key = Math.random();
    const before = new Set(items.filter((i) => i.kind === "user").map((i) => i.id));
    setSending((cur) => [...cur, { key, text: m.prompt, delivery: busy ? m.delivery : "now", before }]);
    const ok = await run(api("POST", `sessions/${session.id}/send`, { prompt: m.prompt, images: m.images, delivery: m.delivery, agentMode: m.agentMode }));
    const drop = () => setSending((cur) => cur.filter((s) => s.key !== key));
    ok ? setTimeout(drop, 5000) : drop();
    return ok;
  };
  const waiting = (session.outbox?.length ?? 0) + sending.length;
  const sentBefore = useRef(waiting);
  // A message you just sent always comes into view, even if you'd scrolled up to read.
  useEffect(() => {
    if (waiting > sentBefore.current) follow.jump();
    sentBefore.current = waiting;
  }, [waiting]);

  const groups = useMemo(() => groupTools(items), [items]);
  const { times, repeats } = useMemo(() => messageTimes(items), [items]);
  useEffect(() => {
    if (whole || !groups.length) return;
    const f = requestAnimationFrame(() => setTimeout(() => setWhole(true)));
    return () => cancelAnimationFrame(f);
  }, [whole, groups.length]);
  const drawn = whole ? groups : groups.slice(-NEWEST_FIRST);
  const busy = session.status === "running" || session.status === "starting";
  const last = items[items.length - 1];
  // A model turn is live and nothing below the last row says what it's doing. A reasoning row says
  // "Thinking…" itself, and a running tool shows its own state.
  const thinking = busy && !!session.turnLive && !session.pending && last?.kind !== "reasoning" && last?.status !== "running";
  // Which canvas you had in front, and whether you'd hidden the pane, survive switching sessions.
  const savedPane = useMemo(() => JSON.parse(localStorage.getItem(canvasPaneKey(session.id)) ?? "{}") as { open?: boolean; id?: string; seen?: string[] }, []);
  const [canvasId, setCanvasId] = useState<string | undefined>(savedPane.id);
  const [paneOpen, setPaneOpen] = useState(savedPane.open ?? !phone);
  const [menu, setMenu] = useState<{ left: number; top: number } | false>(false);
  // Fixed to the viewport, so the pane's overflow can't clip it wherever the button wraps to.
  const toggleMenu = (ev: MouseEvent) => {
    if (menu) return setMenu(false);
    const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ left: Math.max(8, Math.min(b.right - 290, window.innerWidth - 298)), top: b.bottom + 4 });
  };
  const menuWrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: MouseEvent) => { if (!menuWrap.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setMenu(false); menuWrap.current?.querySelector("button")?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [menu]);
  const shownCanvases = session.canvases.filter((c) => c.url && !c.closed);
  const closedCanvases = session.canvases.filter((c) => c.closed);
  const canvas = paneOpen ? shownCanvases.find((c) => c.instanceId === canvasId) ?? shownCanvases[shownCanvases.length - 1] : undefined;
  // The column needs the width, more of it beside a canvas; in a narrower window the to-dos show as
  // the track, which says why.
  const roomy = !useMedia("(max-width: 1000px)");
  const wide = !useMedia("(max-width: 1400px)");
  const wantsColumn = useTodoLayout() === "column" && !!session.todos;
  const todoColumn = wantsColumn && (canvas ? wide : roomy);
  const noColumn = wantsColumn && !todoColumn ? (canvas ? "The to-do column needs a window over 1400 px wide while a canvas is open." : "The to-do column needs a window over 1000 px wide.") : undefined;
  // A canvas the agent just opened comes to the front and opens the pane, including one it opened
  // while you were looking at another session.
  const seenCanvases = useRef(new Set(savedPane.seen ?? shownCanvases.map((c) => c.instanceId)));
  // The canvas you asked to reopen, so it, not another that comes back alongside it, takes the front.
  const wanted = useRef<string | undefined>(undefined);
  const canvasesKey = `${shownCanvases.map((c) => c.instanceId).join()}|${closedCanvases.map((c) => c.instanceId).join()}`;
  useEffect(() => {
    const { fresh, seen } = freshCanvases(seenCanvases.current, session.canvases);
    seenCanvases.current = seen;
    if (fresh.length) {
      const pick = fresh.find((id) => id === wanted.current) ?? fresh[fresh.length - 1];
      wanted.current = undefined;
      setCanvasId(pick);
      // A phone shows a canvas in place of the thread, so there it waits in the ▦ menu.
      if (!phone) setPaneOpen(true);
    }
  }, [canvasesKey]);
  useEffect(() => {
    if (paneOpen && !canvasId) localStorage.removeItem(canvasPaneKey(session.id));
    else localStorage.setItem(canvasPaneKey(session.id), JSON.stringify({ open: paneOpen, id: canvasId, seen: [...seenCanvases.current] }));
  }, [paneOpen, canvasId, canvasesKey]);
  // Whether the strip of watches and scheduled prompts is folded away, remembered per session.
  const [checksHidden, setChecksHidden] = useState(() => localStorage.getItem(checksHiddenKey(session.id)) === "1");
  useEffect(() => setChecksHidden(localStorage.getItem(checksHiddenKey(session.id)) === "1"), [session.id]);
  const toggleChecks = () => {
    const hide = !checksHidden;
    hide ? localStorage.setItem(checksHiddenKey(session.id), "1") : localStorage.removeItem(checksHiddenKey(session.id));
    setChecksHidden(hide);
  };
  const checkCount = (session.watches?.length ?? 0) + (session.prompts?.length ?? 0);
  const watchFailed = !!session.watches?.some((w) => w.failed);
  const [canvasMenu, setCanvasMenu] = useState<{ left: number; top: number } | false>(false);
  const canvasWrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!canvasMenu) return;
    const outside = (e: MouseEvent) => { if (!canvasWrap.current?.contains(e.target as Node)) setCanvasMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setCanvasMenu(false); canvasWrap.current?.querySelector("button")?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    canvasWrap.current?.querySelector<HTMLElement>(".canvas-menu button")?.focus();
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [!!canvasMenu]);
  const toggleCanvasMenu = (ev: MouseEvent) => {
    if (canvasMenu) return setCanvasMenu(false);
    const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setCanvasMenu({ left: Math.max(8, Math.min(b.right - 300, window.innerWidth - 308)), top: b.bottom + 4 });
  };
  const [authMenu, setAuthMenu] = useState<{ left: number; top: number } | false>(false);
  const authWrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!authMenu) return;
    const outside = (e: MouseEvent) => { if (!authWrap.current?.contains(e.target as Node)) setAuthMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setAuthMenu(false); authWrap.current?.querySelector("button")?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    authWrap.current?.querySelector<HTMLElement>(".auth-menu button")?.focus();
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [!!authMenu]);
  const toggleAuthMenu = (ev: MouseEvent) => {
    if (authMenu) return setAuthMenu(false);
    const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setAuthMenu({ left: Math.max(8, Math.min(b.right - 240, window.innerWidth - 248)), top: b.bottom + 4 });
  };
  // A canvas that covers itself with a close button of its own, like the choices image viewer, says
  // so, and the pane hides its × until it's gone: one × in that corner, closing the top thing first.
  const canvasFrame = useRef<HTMLIFrameElement>(null);
  const [canvasCovered, setCanvasCovered] = useState(false);
  useEffect(() => {
    setCanvasCovered(false);
    const cover = (e: MessageEvent) => {
      if (e.origin === location.origin && e.source === canvasFrame.current?.contentWindow && e.data?.type === "switchyard:canvas-cover") setCanvasCovered(!!e.data.covered);
    };
    window.addEventListener("message", cover);
    return () => window.removeEventListener("message", cover);
  }, [canvas?.instanceId]);
  const reopenCanvas = (id: string) => run(api("POST", `sessions/${session.id}/canvas-reopen`, { instanceId: id }));
  focusCanvas = (sid, id) => {
    if (sid !== session.id) return;
    setCanvasId(id);
    setPaneOpen(true);
    if (closedCanvases.some((c) => c.instanceId === id)) { wanted.current = id; reopenCanvas(id); }
  };

  // Rewind drops everything from this message on and puts it back in the message box; fork leaves
  // this session alone and starts a new one from the same point.
  // Kept between updates so rows can skip redrawing; run and onOpen only call state setters, so an
  // older copy of them does the same thing.
  const turnActions = useMemo(() => (item: Item) => html`<${TurnActions} items=${[
    { icon: "rewind", label: "Rewind to here", hint: "Drop the conversation from this message on and put the message back in the box to edit. Files stay as they are.",
      unavailable: busy ? "available once the agent stops or finishes" : undefined,
      act: async () => await askOk({ title: "Rewind to before this message?", text: "Everything after it is removed from this session; files stay as they are.", ok: "Rewind" }) && run(api("POST", `sessions/${session.id}/rewind`, { eventId: item.id }).then((r: any) => setDraft(session.id, r.text, r.images))) },
    { icon: "fork", label: "Fork from here", hint: "A new session with the conversation up to here, and this message ready to edit",
      act: () => run(api("POST", `sessions/${session.id}/fork`, { eventId: item.id }).then((r: any) => { setDraft(r.session.id, r.text, r.images); onOpen(r.session); })) },
  ]} />`, [busy, session.id]);

  const openInTerminal = () => run((session.live ? api("POST", `sessions/${session.id}/park`) : Promise.resolve()).then(() => {
    const cmd = `copilot --resume ${session.id}`;
    return navigator.clipboard.writeText(cmd).then(() => tell(`Copied: ${cmd}. Paste it in a terminal. Switchyard shows the session as "open in a terminal" until you close it there.`));
  }));

  // Questions sit straight after the thread, above anything you've queued: the agent asked them first.
  // Answering is a reply, like sending a message, so the thread follows what comes next.
  const answer = (p: Pending, response: unknown) => { follow.jump(); return run(api("POST", `sessions/${session.id}/answer`, { requestId: p.requestId, response })); };
  // The first question takes its answer from the message box, which shows its choices.
  const docked = session.elsewhere ? undefined : detail?.pending.find((p) => p.kind === "ask");
  const relayNote = (p: Pending) => html`<${RelayNote} p=${p} sessionId=${session.id} canvases=${session.canvases} />`;
  const cards = detail?.pending.map((p) => html`<${PendingCard} key=${p.requestId} p=${p} docked=${p === docked} note=${relayNote(p)} onAnswer=${(response: unknown) => answer(p, response)} />`);
  const outboxRow = (o: Outgoing, n: number) => html`
    <div class="user-turn" key=${o.id ?? o.messageId ?? `steer-${n}`}>
      <div class="msg user outgoing" title=${o.delivery === "next" ? "Reaches the agent at its next step" : "Sent once this run has finished"}>
        <${UserText} text=${o.text} />
        <div class="small-text outgoing-status">
          <span>${o.delivery === "next" ? "Delivering at the next step…" : "Queued until this run finishes"}</span>
        </div>
      </div>
      ${o.id && html`<${TurnActions} always=${true} items=${[
        ...(o.delivery === "after" ? [{ icon: "send", label: "Send now", hint: "The agent reads it at its next step instead of after this run", act: () => run(api("POST", `sessions/${session.id}/send-now`, { queueId: o.id })) }] : []),
        { icon: "edit", label: "Edit", hint: "Take it out of the queue and back into the message box", act: () => run(api("POST", `sessions/${session.id}/unqueue`, { queueId: o.id }).then((r: any) => setDraft(session.id, r.text, r.images))) },
        { icon: "remove", label: "Remove", hint: "Take it out of the queue", act: () => run(api("POST", `sessions/${session.id}/unqueue`, { queueId: o.id })) },
      ]} />`}
      ${o.messageId && html`<${TurnActions} always=${true} items=${[
        { icon: "edit", label: "Edit", hint: "Take it back before the agent reads it, into the message box", act: () => run(api("POST", `sessions/${session.id}/withdraw`, { messageId: o.messageId }).then((r: any) => setDraft(session.id, r.text, r.images))) },
        { icon: "remove", label: "Remove", hint: "Take it back before the agent reads it", act: () => run(api("POST", `sessions/${session.id}/withdraw`, { messageId: o.messageId })) },
      ]} />`}
    </div>`;
  const sendingRow = (s: (typeof sending)[number]) => html`
    <div class="user-turn" key=${s.key}>
      ${s.delivery === "now"
        ? html`<div class="msg user"><${UserText} text=${s.text} /></div>`
        : html`<div class="msg user outgoing"><${UserText} text=${s.text} /><div class="small-text">${s.delivery === "next" ? "Delivering at the next step…" : "Queued until this run finishes"}</div></div>`}
    </div>`;
  // The agent gets every steer before any queued message, so a steer you just sent goes above them.
  const outbox = (session.outbox ?? []).map((o, n) => ({ o, n }));
  const steer = (d: string) => d !== "after";
  const outgoing: ({ o: Outgoing; n: number } | { s: (typeof sending)[number] })[] = [
    ...outbox.filter((x) => steer(x.o.delivery)), ...sending.filter((s) => steer(s.delivery)).map((s) => ({ s })),
    ...outbox.filter((x) => !steer(x.o.delivery)), ...sending.filter((s) => !steer(s.delivery)).map((s) => ({ s })),
  ];

  return html`
    <div class="session">
      <header class="session-head"><${ListButton} />
        <${Signal} status=${session.elsewhere ? "running" : session.status} cloud=${cloudRunning(session) > 0 || !!session.remote} title=${cloudRunning(session) ? `${session.status}. ${cloudLabel(cloudRunning(session))}` : session.remote ? `${session.status}, in a cloud sandbox on ${session.remote.repo}` : undefined} />
        <h1 class="t">${session.title}</h1>
        <span class="muted">${session.elsewhere ? `open in a terminal (pid ${session.elsewhere})` : session.pending ? "needs you" : session.resultWaiting ? "result waiting" : session.turnOver ? waitLabel(session) : session.closedAt ? "closed" : session.queued ? "queued for memory" : session.status}${session.live || session.status === "parked" || session.status === "recovering" || session.status === "starting" ? "" : " · parked"}${session.background && !session.waitingOnShells ? ` · ${session.background.length} background command${session.background.length > 1 ? "s" : ""} running` : ""}</span>
        ${!!session.schedules && !session.prompts && html`<${ScheduleMark} s=${session} />`}
        ${checkCount > 0 && html`<button class=${`ghost small sched ${checksHidden && watchFailed ? "failed" : ""}`} aria-expanded=${checksHidden ? "false" : "true"}
            title=${`${session.watches?.length ?? 0} watch${session.watches?.length === 1 ? "" : "es"} and ${session.prompts?.length ?? 0} scheduled prompt${session.prompts?.length === 1 ? "" : "s"}.${checksHidden && watchFailed ? " A watch is failing." : ""} Click to ${checksHidden ? "show" : "hide"} them.`}
            onClick=${toggleChecks}>⏱ ${checkCount} check${checkCount === 1 ? "" : "s"} ${checksHidden ? "▸" : "▾"}</button>`}
        ${!!session.held?.length && html`<span class="held-mark" title="Copilot doesn't run a session's scheduled prompts while it waits on your answer; they run once you answer.">⏸ ${heldLine(session.held)}</span>`}
        ${session.remote && html`<${RemoteLink} r=${session.remote} />`}
        ${cloudLinks(session).map((c) => html`<a class=${`cloud-link ${c.running ? "running" : ""}`} href=${c.url} target="_blank" rel="noopener noreferrer"
            title=${`Copilot cloud task, started ${new Date(c.startedAt).toLocaleString()}. ${c.running ? "The command waiting on it is still running." : "The command waiting on it has finished."} Opens it on GitHub.`}>
            <${CloudShape} class="cloud-icon" />Cloud<span class="muted">${c.running ? "running" : "done"}</span></a>`)}
        <div class="grow"></div>
        ${session.canvases.length > 0 && html`
          <div class="menu-wrap canvas-switch" ref=${canvasWrap}>
            <button class=${`small ${canvas ? "on" : "ghost"}`} aria-haspopup="true" aria-expanded=${!!canvasMenu} title="Canvases" onClick=${toggleCanvasMenu}>
              <span class="canvas-switch-label">▦ ${canvas ? canvas.title : `Canvases · ${session.canvases.length}`}</span> ▾
            </button>
            ${canvasMenu && html`
              <div class="menu canvas-menu" style=${`left:${canvasMenu.left}px;top:${canvasMenu.top}px`}>
                ${[...session.canvases].reverse().map((c) => html`
                  <div class=${`canvas-row ${c === canvas ? "on" : ""}`}>
                    <button title=${c.from ? `${c.title}, from ${sessionTitle(c.from)}` : c.title} onClick=${() => { focusCanvas(session.id, c.instanceId); setCanvasMenu(false); }}>${c === canvas ? "● " : ""}${c.title}${c.from && html`<span class="muted"> · ${sessionTitle(c.from)}</span>`}</button>
                    ${c.url?.includes("/ui/page.html") && !c.from && (() => {
                      const pin = pinned.find((a) => a.sessionId === session.id && a.instanceId === c.instanceId);
                      return html`<button class=${`pin ${pin ? "on" : ""}`} aria-pressed=${!!pin} aria-label=${pin ? `Unpin ${c.title} from the icon bar` : `Pin ${c.title} to the icon bar`}
                        title=${pin ? "Pinned to the icon bar as an add-on. Click to unpin." : "Pin to the icon bar as an add-on, to open it from anywhere"}
                        onClick=${() => run(pin ? api("DELETE", `addons/${encodeURIComponent(pin.id)}`) : api("POST", "addons", { sessionId: session.id, instanceId: c.instanceId }))}>
                        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><path d="M6 2h4l-.5 4 2.5 2.5H4L6.5 6zM8 8.5V14" fill=${pin ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>
                      </button>`;
                    })()}
                  </div>`)}
              </div>`}
          </div>`}
        ${session.needsAuth.length > 0 && html`
          <div class="menu-wrap auth-switch" ref=${authWrap}>
            <button class="ghost small" aria-haspopup="true" aria-expanded=${!!authMenu} onClick=${toggleAuthMenu}
              aria-label=${`Sign in to ${session.needsAuth.length} MCP server${session.needsAuth.length > 1 ? "s" : ""}`} title=${`Needs sign-in: ${session.needsAuth.join(", ")}`}>
              <svg class="auth-key" viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="8" r="3" /><path d="M8 8h7M12 8v3M14.5 8v2" /></svg>
              <span class="auth-count">${session.needsAuth.length}</span>
            </button>
            ${authMenu && html`
              <div class="menu auth-menu" style=${`left:${authMenu.left}px;top:${authMenu.top}px`} onClick=${() => setAuthMenu(false)}>
                <div class="menu-label">Needs sign-in</div>
                ${session.needsAuth.map((name) => html`<button onClick=${() => run(api("POST", `sessions/${session.id}/mcp`, { serverName: name }).then((r: any) => r.url && window.open(r.url, "_blank")))}>${name}</button>`)}
              </div>`}
          </div>`}
        <div class="menu-wrap" ref=${menuWrap}>
          <button class="ghost small" onClick=${toggleMenu} title="More" aria-label="More actions" aria-haspopup="true" aria-expanded=${!!menu}>⋯</button>
          ${menu && html`
            <div class="menu session-menu" style=${`left:${menu.left}px;top:${menu.top}px`} onClick=${() => setMenu(false)}>
              <button onClick=${async () => { const t = await askText({ title: "Session name", value: session.title, ok: "Rename" }); if (t) run(api("PATCH", `sessions/${session.id}`, { title: t })); }}>Rename</button>
              <button title="A link that opens this session in its Switchyard window" onClick=${() => run(copyLink(sessionLink(location.origin, session.id)))}>Copy link</button>
              ${!AWAY && WINDOW !== popOutName({ sessionId: session.id }) && html`<button title="Its own window, which you can tile beside the app it works on" onClick=${() => run(openPopOut({ sessionId: session.id }))}>Open in new window</button>`}
              <button onClick=${openInTerminal}>Open in terminal (copies command)</button>
              <button role="menuitemcheckbox" aria-checked=${session.wake ? "true" : "false"} title="When background work finishes after the agent stopped, Switchyard sends it a message to pick the result up and finish. Automation runs do this unless you turn it off." onClick=${() => run(api("PATCH", `sessions/${session.id}`, { wake: !session.wake }))}>${session.wake ? "✓ " : ""}Wake when background work finishes</button>
              ${session.live && html`<button disabled=${busy || !!session.background} title=${busy ? "It can't park while it's working." : session.background ? "It can't park while a background command runs." : `Free this session's memory; it resumes when you send a message.${session.schedules ? ` Its ${session.schedules === 1 ? "scheduled prompt pauses" : `${session.schedules} scheduled prompts pause`} until it resumes, then ${session.schedules === 1 ? "restarts its" : "restart their"} interval. A Switchyard restart leaves it parked.` : ""}`} onClick=${() => run(api("POST", `sessions/${session.id}/park`))}>Park</button>`}
              ${session.closedAt
                ? html`<button onClick=${() => run(api("PATCH", `sessions/${session.id}`, { closed: false }))}>Reopen session</button>`
                : html`<button title="Stop it, park it and take it out of the list. Nothing is deleted; find it with ⌘K." onClick=${() => onClose(session.id)}>Close session</button>`}
              <div class="menu-label">Move to effort</div>
              ${efforts.filter((e) => e.id !== session.effortId).map((e) => html`<button onClick=${() => run(api("PATCH", `sessions/${session.id}`, { effortId: e.id }))}>${e.name}</button>`)}
              <button onClick=${async () => {
                const name = await askText({ title: "Name for the new effort", value: session.title, ok: "Create" });
                if (!name) return;
                run(api("POST", "efforts", { name })
                  .then((r: { effort: Effort }) => api("PATCH", `sessions/${session.id}`, { effortId: r.effort.id }).then(() => onOpen({ ...session, effortId: r.effort.id }))));
              }}>New effort…</button>
            </div>`}
        </div>
      </header>
      ${(session.watches || session.prompts) && !checksHidden && html`<${ChecksStrip} watches=${session.watches} prompts=${session.prompts} live=${session.live}
          onStopWatch=${(w: Watch) => run(api("DELETE", `sessions/${session.id}/watches/${w.id}`))}
          onStopPrompt=${(p: Prompt) => run(api("POST", `sessions/${session.id}/command`, { name: "every", input: `stop ${p.id}` }))} />`}
      ${session.todos && !todoColumn && html`<${TodoTrack} todos=${session.todos} why=${noColumn} />`}
      <div class=${`split ${canvas ? "with-canvas" : ""}`}>
        <div class="thread">
        <div class="transcript follow" ref=${follow.scroller}>
          <div class="transcript-body" ref=${follow.body} data-session=${session.id}>
          ${!detail && html`<div class="muted pad">Loading…</div>`}
          ${drawn.map(function draw(g: Group): unknown {
            return Array.isArray(g) ? html`<${ToolGroup} key=${g[0].id} tools=${g} />`
              : "fold" in g ? html`<${ScheduledFold} key=${groupKey(g)} fold=${g} draw=${draw} />`
              : html`<${Row} key=${g.id} item=${g} time=${times.get(g.id)} repeat=${repeats.has(g.id)} actions=${turnActions} sessionId=${session.id} thinking=${busy && !!session.turnLive && g === items[items.length - 1]} />`;
          })}
          ${cards}
          ${busy && !items[items.length - 1]?.streaming && (session.turnOver
            ? html`<div class="working-subs" role="status"><div class="working" aria-hidden="true"><span></span><span></span><span></span></div>
                The agent's turn is over; it's ${waitLabel(session)}${waitingNames(session).length ? ":" : ""}
                ${waitingNames(session).map((w, n) => html`${n ? ", " : " "}${w.agentId ? html`<button class="link" onClick=${() => openAgent(session.id, w.agentId!)}>${w.name}</button>` : w.name}`)}</div>`
            : html`<div class="working-subs" role="status" aria-label=${thinking ? "Thinking" : session.status === "starting" ? "Starting" : "Working"}><div class="working" aria-hidden="true"><span></span><span></span><span></span></div>${thinking ? "Thinking…" : session.status === "starting" && (session.queued ? "Queued for memory…" : "Starting…")}</div>`)}
          ${!busy && session.resultWaiting && html`<div class="result-waiting" role="status">
            Waiting for your next message, which hands the agent its result: ${session.resultWaiting}
            ${session.background && html`<br />Still running: ${session.background.join(", ")}`}</div>`}
          ${!busy && !session.resultWaiting && session.background && html`<div class="working-subs" role="status">
            The turn is over; ${session.background.length > 1 ? `${session.background.length} background commands are` : "a background command is"} still running: ${session.background.join(", ")}</div>`}
          ${outgoing.map((x) => ("o" in x ? outboxRow(x.o, x.n) : sendingRow(x.s)))}
          </div>
          <${JumpToLatest} follow=${follow} busy=${busy} />
        </div>
        <${Timeline} follow=${follow} items=${items} />
        </div>
        ${todoColumn && html`<${TodoColumn} todos=${session.todos!} />`}
        ${canvas && html`
          <div class="canvas-pane">
            <button class="canvas-x" hidden=${canvasCovered} aria-label=${`Hide ${canvas.title}`} title="Hide (▦ in the header brings it back)" onClick=${() => setPaneOpen(false)}><svg aria-hidden="true" viewBox="0 0 10 10" width="10" height="10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>
            <iframe key=${canvas.instanceId} ref=${canvasFrame} class="canvas" src=${AWAY ? sameOrigin(canvas.url!) : canvas.url} title=${canvas.title} sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>
          </div>`}
      </div>
      ${session.elsewhere
        ? html`<div class="composer muted pad">This session is open in a terminal. Close it there to continue here.</div>`
        : html`<${Composer} sessionId=${session.id} busy=${busy} choice=${{ model: session.model, effort: session.effort, context: session.context }}
            onChoice=${(c: Choice) => run(api("POST", `sessions/${session.id}/model`, c))}
            question=${docked} questionNote=${docked && relayNote(docked)} onAnswer=${docked && ((response: unknown) => answer(docked, response))}
            onSend=${send} onStop=${() => run(api("POST", `sessions/${session.id}/abort`))} />`}
    </div>`;
}

function AgentView({ session, agentId, detail, parent, onBack }: { session: Session; agentId: string; detail?: Detail; parent?: Detail; onBack: () => void }) {
  const groups = useMemo(() => groupTools(detail?.items ?? []), [detail?.items]);
  const { times, repeats } = useMemo(() => messageTimes(detail?.items ?? []), [detail?.items]);
  const row = parent?.items.find((i) => i.kind === "subagent" && i.agentId === agentId);
  const status: Status = row?.status === "running" ? "running" : row?.status === "error" ? "failed" : "idle";
  const follow = useFollow();
  return html`
    <div class="session">
      <header class="session-head"><${ListButton} />
        <button class="ghost small" onClick=${onBack} title=${`Back to ${session.title}`}>← Back</button>
        <${Signal} status=${status} />
        <h1 class="t">${row?.name ?? "Sub-agent"}</h1>
        <span class="muted">${row?.detail ? `${row.detail} · ` : ""}${status === "running" ? "working" : status === "failed" ? "failed" : "done"}</span>
      </header>
      <div class="transcript follow" ref=${follow.scroller}>
        <div class="transcript-body" ref=${follow.body} data-session=${session.id}>
        ${!detail && html`<div class="muted pad">Loading…</div>`}
        ${detail && !detail.items.length && html`<div class="muted pad">Nothing yet.</div>`}
        ${groups.map(function draw(g: Group): unknown {
          return Array.isArray(g) ? html`<${ToolGroup} key=${g[0].id} tools=${g} />` : "fold" in g ? html`<${ScheduledFold} key=${groupKey(g)} fold=${g} draw=${draw} />` : html`<${Row} key=${g.id} item=${g} time=${times.get(g.id)} repeat=${repeats.has(g.id)} sessionId=${session.id} />`;
        })}
        ${status === "running" && !detail?.items[detail.items.length - 1]?.streaming && html`<div class="working" role="status" aria-label="Working"><span></span><span></span><span></span></div>`}
        </div>
        <${JumpToLatest} follow=${follow} busy=${status === "running"} />
      </div>
      <div class="composer composer-bar"><span class="muted">Read-only: a sub-agent takes instructions only from the session that started it.</span></div>
    </div>`;
}

function ExternalView({ ext, detail, efforts, run, onAdopted }: { ext: External; detail?: Detail; efforts: Effort[]; run: (p: Promise<unknown>) => Promise<unknown>; onAdopted: (s: Session) => void }) {
  const groups = useMemo(() => groupTools(detail?.items ?? []), [detail?.items]);
  const { times, repeats } = useMemo(() => messageTimes(detail?.items ?? []), [detail?.items]);
  const follow = useFollow();
  const [target, setTarget] = useState(ext.effortId ?? "scratch");
  return html`
    <div class="session">
      <header class="session-head"><${ListButton} />
        <${Signal} status=${ext.live ? ext.status : "parked"} />
        <h1 class="t">${ext.title}</h1>
        <span class="muted">${ext.live ? `in a terminal · pid ${ext.pid} · read-only` : "closed in its terminal"}</span>
      </header>
      <div class="transcript follow" ref=${follow.scroller}>
        <div class="transcript-body" ref=${follow.body} data-session=${ext.id}>
        ${!detail && html`<div class="muted pad">Loading…</div>`}
        ${groups.map(function draw(g: Group): unknown {
          return Array.isArray(g) ? html`<${ToolGroup} key=${g[0].id} tools=${g} />` : "fold" in g ? html`<${ScheduledFold} key=${groupKey(g)} fold=${g} draw=${draw} />` : html`<${Row} key=${g.id} item=${g} time=${times.get(g.id)} repeat=${repeats.has(g.id)} sessionId=${ext.id} />`;
        })}
        </div>
        <${JumpToLatest} follow=${follow} busy=${ext.live && ext.status === "running"} />
      </div>
      <div class="composer composer-bar">
        ${ext.live
          ? html`<span class="muted">Running in a terminal, so switchyard only reads it. Close it there to move it in.</span>`
          : html`<span>Move into switchyard, under</span>
              <select aria-label="Effort" value=${target} onChange=${(e: any) => setTarget(e.target.value)}>${efforts.map((e) => html`<option value=${e.id}>${e.name}</option>`)}</select>
              <button class="primary" onClick=${() => run(api("POST", `sessions/${ext.id}/adopt`, { effortId: target }).then(onAdopted))}>Move in</button>`}
      </div>
    </div>`;
}

/** A ⋯ button beside one of your messages, opening its actions. It sits outside the bubble's flow, so it adds no height. */
// Shown beside your message when you point at it or tab to it, so they're one click away.
const TURN_ICONS: Record<string, string> = {
  rewind: "M2.5 2.5v4h4 M2.9 6.5A5.5 5.5 0 1 1 3.6 10.8",
  edit: "M10.5 2.5l3 3-8 8H2.5v-3z M9 4l3 3",
  remove: "M4 4l8 8 M12 4l-8 8",
  send: "M8 13V3 M3.5 7.5 8 3l4.5 4.5",
  fork: "M4 4.5v1a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-1 M8 7.5v4",
};
// "always" keeps them showing, for a queued message that's waiting on you.
// An item with "unavailable" set shows disabled, with that as its tooltip.
function TurnActions({ items, always }: { items: { icon: string; label: string; hint?: string; unavailable?: string; act: () => unknown }[]; always?: boolean }) {
  return html`<div class=${`turn-actions ${always ? "always" : ""}`} role="group" aria-label="Message actions">${items.map((i) => html`
    <button class="turn-btn" aria-label=${i.label} title=${i.unavailable ? `${i.label}: ${i.unavailable}` : `${i.label}: ${i.hint ?? ""}`} disabled=${!!i.unavailable} onClick=${i.act}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d=${TURN_ICONS[i.icon]} />
        ${i.icon === "fork" && html`<circle cx="4" cy="3" r="1.5" /><circle cx="12" cy="3" r="1.5" /><circle cx="8" cy="13" r="1.5" />`}
      </svg>
    </button>`)}</div>`;
}

// One image viewer for the whole window; any image in the transcript opens it.
let showImage: (src: string, from: HTMLElement) => void = () => {};
let showFile: (sessionId: string, file: FileInfo, from: HTMLElement) => void = () => {};
const openImage = (src: string, from: HTMLElement) => showImage(src, from);

function Settings({ broker, quietNow, run, onClose }: { broker: BrokerSettings; quietNow: boolean; run: (p: Promise<unknown>) => Promise<boolean>; onClose: () => void }) {
  const quiet = broker.quietHours;
  const pushOn = !!broker.push?.on;
  const [pushSent, setPushSent] = useState(false);
  const setQuiet = (patch: Partial<QuietHours>) => run(api("PATCH", "settings", { quietHours: patch }));
  const [motion, setMotion] = useState(localStorage.getItem(MOTION_KEY) === "full");
  const [reduce, setReduce] = useState(reducedMotion.matches);
  const [notify, setNotify] = useState(AWAY || typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const [muted, setMuted] = useState(!!localStorage.getItem(MUTE_KEY));
  const [theme, setTheme] = useState(localStorage.getItem(THEME_KEY) ?? "system");
  const todos = useTodoLayout();
  const pickTheme = (id: string) => {
    setTheme(id);
    id === "system" ? localStorage.removeItem(THEME_KEY) : localStorage.setItem(THEME_KEY, id);
    (window as any).switchyardTheme?.();
  };
  const mute = (off: boolean) => { setMuted(off); off ? localStorage.setItem(MUTE_KEY, "1") : localStorage.removeItem(MUTE_KEY); };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    const change = () => setReduce(reducedMotion.matches);
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    reducedMotion.addEventListener("change", change);
    document.addEventListener("keydown", keys);
    return () => { reducedMotion.removeEventListener("change", change); document.removeEventListener("keydown", keys); opener?.focus(); };
  }, []);
  const setFull = (on: boolean) => {
    setMotion(on);
    on ? localStorage.setItem(MOTION_KEY, "full") : localStorage.removeItem(MOTION_KEY);
    document.documentElement.classList.toggle("motion", on);
  };
  return html`
    <div class="overlay" onClick=${onClose}>
      <div ref=${box} role="dialog" aria-modal="true" aria-labelledby="settings-title" class="settings" onClick=${(e: Event) => e.stopPropagation()}>
        <header><h2 id="settings-title">Settings</h2><button class="ghost small" aria-label="Close" title="Close (Esc)" onClick=${onClose}>×</button></header>
        <fieldset class="themes">
          <legend>Theme</legend>
          ${themes().map(([id, label]) => html`
            <button class=${`theme-card ${theme === id ? "on" : ""}`} aria-pressed=${theme === id} data-theme=${id === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "daylight" : "night") : id} onClick=${() => pickTheme(id)}>
              <span class="panes" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="swatch"><i class="sig sig-running" aria-hidden="true"></i><i class="sig sig-waiting" aria-hidden="true"></i><i aria-hidden="true" style="background: var(--blue)"></i><span>${label}</span></span>
            </button>`)}
        </fieldset>
        <fieldset class="seg">
          <legend>Animation</legend>
          <button class=${motion ? "" : "on"} aria-pressed=${!motion} onClick=${() => setFull(false)}>Follow macOS</button>
          <button class=${motion ? "on" : ""} aria-pressed=${motion} onClick=${() => setFull(true)}>Always animate</button>
        </fieldset>
        <p class="muted">${reduce
          ? "Reduce Motion is on in macOS, so following it means indicators fade instead of moving."
          : "Reduce Motion is off in macOS, so both choices animate fully."}</p>
        <fieldset class="seg">
          <legend>To-dos</legend>
          <button class=${todos === "track" ? "on" : ""} aria-pressed=${todos === "track"} onClick=${() => setTodoLayout("track")}>Track under the header</button>
          <button class=${todos === "column" ? "on" : ""} aria-pressed=${todos === "column"} onClick=${() => setTodoLayout("column")}>Column beside the thread</button>
        </fieldset>
        <p class="muted">Where a session's to-do list shows while it has open ones. The column needs a window over 1000 px wide, or over 1400 px with a canvas open; in a narrower one it shows as the track.</p>
        <div class="setting-row">
          <span><b>Icon bar order</b><br /><span class="muted">Drag a button in the icon bar to move it (on a touchscreen, hold it first), or focus it and press ⌥↑ or ⌥↓. Every window on this Mac shares the order.</span></span>
          <button class="small" disabled=${!broker.barOrder?.length} onClick=${() => run(api("PATCH", "settings", { barOrder: [] }))}>${broker.barOrder?.length ? "Reset to default" : "Default order"}</button>
        </div>
        <div class="setting-row">
          <span><b>Notifications</b><br /><span class="muted">When a session needs you or finishes, from the window showing it or its effort, else the main window. Sub-sessions and automation runs only notify when they need you or fail; otherwise their names turn bold until you open them.</span></span>
          ${notify === "granted" ? html`
              <span class="seg" role="group" aria-label="Notifications">
                <button class=${muted ? "" : "on"} aria-pressed=${!muted} onClick=${() => mute(false)}>On</button>
                <button class=${muted ? "on" : ""} aria-pressed=${muted} onClick=${() => mute(true)}>Off</button>
              </span>`
            : notify === "denied" ? html`<span class="muted">Blocked in Edge's site settings</span>`
            : notify === "unsupported" ? html`<span class="muted">${AWAY ? "Only in the Mac's windows" : "Not available"}</span>`
            : html`<button class="small" onClick=${() => Notification.requestPermission().then(setNotify)}>Turn on</button>`}
        </div>
        <div class="setting-row">
          <span><b>Push to my phone</b><br /><span class="muted">Sends the same notifications, titles only, to the ntfy app unless you've used the Mac in the last 3 minutes, and a secret card that's still open after 20 seconds with the Mac untouched. Tapping one opens the session over Tailscale. The ntfy topic is in the Keychain (service switchyard, account ntfy-topic).</span><br /><button class="small" onClick=${() => run(api("POST", "push-test")).then(setPushSent)}>Send a test</button>${pushSent ? html` <span class="muted" role="status">Sent</span>` : ""}</span>
          <span class="seg" role="group" aria-label="Push to my phone">
            <button class=${pushOn ? "on" : ""} aria-pressed=${pushOn} onClick=${() => run(api("PATCH", "settings", { push: { on: true } }))}>On</button>
            <button class=${pushOn ? "" : "on"} aria-pressed=${!pushOn} onClick=${() => run(api("PATCH", "settings", { push: { on: false } }))}>Off</button>
          </span>
        </div>
        <div class="setting-row">
          <span><b>Keep the Mac awake</b><br /><span class="muted">While any session, sub-agent, automation run or background command works, and for 5 minutes after. The display can still sleep.</span></span>
          <span class="seg" role="group" aria-label="Keep the Mac awake">
            <button class=${broker.keepAwake ? "on" : ""} aria-pressed=${broker.keepAwake} onClick=${() => run(api("PATCH", "settings", { keepAwake: true }))}>On</button>
            <button class=${broker.keepAwake ? "" : "on"} aria-pressed=${!broker.keepAwake} onClick=${() => run(api("PATCH", "settings", { keepAwake: false }))}>Off</button>
          </span>
        </div>
        <div class="setting-row">
          <span><b>Keep Claude's cache warm</b><br /><span class="muted">While a session on a Claude model waits on its own background command or sub-agent, check back every 4 minutes, for up to an hour, so its 5-minute prompt cache doesn't lapse. Check-backs don't count as your messages.</span></span>
          <span class="seg" role="group" aria-label="Keep Claude's cache warm">
            <button class=${broker.checkBack ? "on" : ""} aria-pressed=${broker.checkBack} onClick=${() => run(api("PATCH", "settings", { checkBack: true }))}>On</button>
            <button class=${broker.checkBack ? "" : "on"} aria-pressed=${!broker.checkBack} onClick=${() => run(api("PATCH", "settings", { checkBack: false }))}>Off</button>
          </span>
        </div>
        <div class="setting-row">
          <span><b>Quiet hours</b>${quiet.on && quietNow ? html` <span class="tag">Quiet now</span>` : ""}<br /><span class="muted">No notifications, sounds or amber in Sketchybar. Switchyard still shows what needs you. A failure still notifies without a sound, and so does a question from a session you messaged in the last 10 minutes. When they end, one notification sums up what's waiting.</span></span>
          <span class="seg" role="group" aria-label="Quiet hours">
            <button class=${quiet.on ? "on" : ""} aria-pressed=${quiet.on} onClick=${() => setQuiet({ on: true })}>On</button>
            <button class=${quiet.on ? "" : "on"} aria-pressed=${!quiet.on} onClick=${() => setQuiet({ on: false })}>Off</button>
          </span>
        </div>
        ${quiet.on && html`
          <div class="quiet-times">
            <${TimeField} label="From" value=${quiet.start} onSave=${(start: string) => setQuiet({ start })} />
            <${TimeField} label="to" value=${quiet.end} onSave=${(end: string) => setQuiet({ end })} />
            <label class="check"><input type="checkbox" checked=${quiet.weekends} onChange=${(e: any) => setQuiet({ weekends: e.target.checked })} /> All weekend</label>
          </div>`}
      </div>
    </div>`;
}

// Saves once you leave the field or press Enter, not as each part of the time is typed, which Edge
// reports as a change of its own.
function TimeField({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => { if (draft && draft !== value) onSave(draft); };
  return html`<label>${label} <input type="time" required value=${draft} onInput=${(e: any) => setDraft(e.target.value)} onBlur=${save} onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter") save(); }} /></label>`;
}

// Each change with its subject, first paragraph and any renders saved for it, side by side.
function WhatsNew({ changes, stale, onClose }: { changes: Change[]; stale: boolean; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    // The image viewer takes Esc first while it's open.
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".overlay.viewer")) { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", keys);
    // Opened from the status popup, which closed behind it, focus goes back to the status button.
    return () => { document.removeEventListener("keydown", keys); (opener?.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>(".rail-foot .chip"))?.focus(); };
  }, []);
  const label = (name: string) => name.replace(/\.[a-z]+$/i, "").replace(/^\d+-/, "").replaceAll("-", " ");
  return html`
    <div class="overlay" onClick=${onClose}>
      <div ref=${box} role="dialog" aria-modal="true" aria-labelledby="news-title" class="settings whats-new-dialog" onClick=${(e: Event) => e.stopPropagation()}>
        <header><h2 id="news-title">What's new in Switchyard</h2><button class="ghost small" aria-label="Close" title="Close (Esc)" onClick=${onClose}>×</button></header>
        ${stale && html`<div class="news-stale" role="status"><span>This window hasn't loaded the newest of these yet. ${updateNote()}</span>
          <button class="small" title="Your unsent text and pictures are kept" onClick=${() => location.reload()}>Reload now</button></div>`}
        ${changes.map((c) => html`
          <article>
            <h3>${c.subject}</h3>
            ${c.summary && html`<p>${c.summary}</p>`}
            <time datetime=${c.date}>${new Date(c.date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
            ${c.images.length > 0 && html`<div class="shots">${c.images.map((n) => {
              const src = `/api/changes/${c.sha}/image?name=${encodeURIComponent(n)}`;
              return html`<button class="shot" title="View larger" onClick=${(e: MouseEvent) => openImage(src, e.currentTarget as HTMLElement)}><img src=${src} alt=${`${c.subject}: ${label(n)}`} loading="lazy" /><span>${label(n)}</span></button>`;
            })}</div>`}
          </article>`)}
      </div>
    </div>`;
}

/** A window served from the Mac itself, where 1Password's own Touch ID prompt shows instead of secret cards. */
const ON_MAC = ["127.0.0.1", "localhost"].includes(location.hostname);

interface SecretRequest { id: string; ref: string; sessionId?: string; label?: { vault: string; item: string; field: string }; title: string; expiresAt: number }

/**
 * A command on the Mac waits for one 1Password value (see secret-requests.ts in the broker). The
 * value goes in a request body only: it never enters the page's state, and the field is cleared
 * before the request leaves, so nothing keeps a copy and the browser has nothing to offer to save.
 */
function SecretCard({ request: r }: { request: SecretRequest }) {
  const field = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, Math.round((r.expiresAt - now) / 1000));
  const [vault, item, ...rest] = r.ref.slice("op://".length).split("/");
  const names = r.label ?? { vault, item, field: rest.join(" › ") };
  const send = () => {
    const value = field.current?.value ?? "";
    if (!value) return setError("Fill the value first");
    field.current!.value = "";
    setBusy(true);
    setError("");
    api("POST", `secret-requests/${encodeURIComponent(r.id)}`, { ref: r.ref, value }).catch((e) => { setError(e.message); setBusy(false); });
  };
  const decline = () => api("DELETE", `secret-requests/${encodeURIComponent(r.id)}`).catch((e) => setError(e.message));
  const label = `secret-${r.id}`;
  return html`<section class="secret-card" aria-labelledby=${`${label}-title`}>
    <h2 id=${`${label}-title`}>1Password value wanted</h2>
    <p><b>${r.title}</b> asks for <span class="secret-ref">${names.vault} › ${names.item} › ${names.field}</span></p>
    <p class="muted secret-full">${r.ref}</p>
    <label for=${label}>${r.label ? r.label.field : rest.at(-1)} of ${names.item}</label>
    <input id=${label} ref=${field} type="password" name="password" autocomplete="current-password" autocapitalize="off" spellcheck=${false} disabled=${busy}
      onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); send(); } }} />
    ${error && html`<p class="secret-error" role="alert">${error}</p>`}
    <div class="secret-actions">
      <span class="muted">${left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left` : "expired"}</span>
      <button class="ghost" onClick=${decline}>Decline</button>
      <button class="primary" onClick=${send} disabled=${busy}>${busy ? "Sending…" : "Send value"}</button>
    </div>
  </section>`;
}

function ImageViewer() {
  const [view, setView] = useState<{ src: string; from: HTMLElement } | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  showImage = (src, from) => setView({ src, from });
  useEffect(() => {
    if (!view) return;
    close.current?.focus();
    const keys = (e: KeyboardEvent) => {
      if (inSecretCard() || (e.key === "Tab" && secretCardStops().length)) return;
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); if (e.key === "Escape") setView(null); }
    };
    document.addEventListener("keydown", keys);
    return () => { document.removeEventListener("keydown", keys); if (view.from.isConnected) view.from.focus(); };
  }, [view]);
  if (!view) return null;
  return html`
    <div class="overlay viewer" onClick=${() => setView(null)}>
      <div role="dialog" aria-modal="true" aria-label="Image" class="viewer-box" onClick=${(e: Event) => e.stopPropagation()}>
        <img src=${view.src} alt="Attached image" />
        <button ref=${close} class="small" onClick=${() => setView(null)}>Close</button>
      </div>
    </div>`;
}

const fileSize = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
// Text and Markdown bigger than this open in their own app; the broker caps what it describes the same way.
const PREVIEW_TEXT_BYTES = 2 * 1024 * 1024;

// A file a message names, shown in place: pictures, video, PDFs, web pages, Markdown and text. On
// this Mac it can also open the file in its own app or show it in Finder.
function FileViewer() {
  const [view, setView] = useState<{ sessionId: string; file: FileInfo; from: HTMLElement } | null>(null);
  const [text, setText] = useState<string | { error: string } | undefined>();
  const close = useRef<HTMLButtonElement>(null);
  showFile = (sessionId, file, from) => { setText(undefined); setView({ sessionId, file, from }); };
  const src = view ? fileUrl(view.sessionId, view.file.path) : "";
  const textual = view && (view.file.kind === "markdown" || view.file.kind === "text") && view.file.size <= PREVIEW_TEXT_BYTES;
  useEffect(() => {
    if (!view) return;
    close.current?.focus();
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setView(null); } };
    document.addEventListener("keydown", keys);
    if (textual) fetch(src).then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText)))).then(setText, (e) => setText({ error: String(e.message ?? e) }));
    return () => { document.removeEventListener("keydown", keys); if (view.from.isConnected) view.from.focus(); };
  }, [view]);
  if (!view) return null;
  const { file } = view;
  const openIt = (reveal: boolean) => call("POST", `sessions/${encodeURIComponent(view.sessionId)}/open`, { path: file.path, reveal }).then(() => setView(null), (e) => askOk({ title: "Couldn't open it", text: e.message, cancel: null }));
  const body = file.kind === "image" ? html`<img src=${src} alt=${fileName(file.path)} />`
    : file.kind === "video" ? html`<video src=${src} controls autoplay></video>`
    : file.kind === "pdf" ? html`<iframe src=${src} title=${fileName(file.path)}></iframe>`
    : file.kind === "html" ? html`<iframe src=${src} sandbox="allow-scripts" title=${fileName(file.path)}></iframe>`
    : textual ? (text === undefined ? html`<div class="muted pad">Loading…</div>`
      : typeof text === "object" ? html`<div class="muted pad">Couldn't read it: ${text.error}</div>`
      : file.kind === "markdown" ? html`<div class="md file-text" dangerouslySetInnerHTML=${md(text, false)}></div>`
      : html`<pre class="file-text">${text}</pre>`)
    : html`<div class="muted pad">${file.kind === "folder" ? "A folder." : `No preview for this kind of file (${fileSize(file.size)}).`}</div>`;
  return html`
    <div class="overlay viewer" onClick=${() => setView(null)}>
      <div role="dialog" aria-modal="true" aria-label=${fileName(file.path)} class="viewer-box file-viewer" onClick=${(e: Event) => e.stopPropagation()}>
        <header class="file-head">
          <div class="file-title"><strong>${fileName(file.path)}</strong><span class="muted" title=${file.path}>${file.path}</span></div>
          ${onThisMac && html`<button class="small" onClick=${() => openIt(false)}>Open</button><button class="small" onClick=${() => openIt(true)}>Show in Finder</button>`}
          ${!onThisMac && file.kind !== "folder" && html`<a class="file-download" href=${src} download=${fileName(file.path)} target="_blank">Download</a>`}
          <button class="small" onClick=${() => navigator.clipboard.writeText(file.path)}>Copy path</button>
          <button ref=${close} class="small" onClick=${() => setView(null)}>Close</button>
        </header>
        <div class=${`file-body file-${file.kind}`}>${body}</div>
      </div>
    </div>`;
}

// Every shortcut, from the same table the key handler reads.
function Shortcuts({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", keys);
    return () => { document.removeEventListener("keydown", keys); if (opener?.isConnected) opener.focus(); };
  }, []);
  const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
  return html`
    <div class="overlay" onClick=${onClose}>
      <div ref=${box} role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" class="settings shortcuts" onClick=${(e: Event) => e.stopPropagation()}>
        <header><h2 id="shortcuts-title">Keyboard shortcuts</h2><button class="ghost small" aria-label="Close" onClick=${onClose}>×</button></header>
        <div class="groups">${groups.map((g) => html`
          <section>
            <h3>${g}</h3>
            <dl>${SHORTCUTS.filter((s) => s.group === g).map((s) => html`<dt>${s.keys.split(" or ").map((k, i) => html`${i ? " or " : ""}<kbd>${k}</kbd>`)}</dt><dd>${s.does}</dd>`)}</dl>
          </section>`)}</div>
      </div>
    </div>`;
}

function Finder({ efforts, sessions, external, onPick, onClose }: { efforts: Effort[]; sessions: Session[]; external: External[]; onPick: (e: string | undefined, s?: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  // autofocus only applies on page load, not to inputs rendered later.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, []);
  const name = (id?: string) => efforts.find((e) => e.id === id)?.name ?? "Terminal";
  const rows = [
    ...efforts.map((e) => ({ key: `e-${e.id}`, label: e.name, sub: "effort", status: rollup(sessions.filter((s) => s.effortId === e.id).map((s) => s.status)), go: () => onPick(e.id) })),
    ...sessions.map((s) => ({ key: s.id, label: s.title, sub: `${name(s.effortId)}${s.closedAt ? " · closed" : ""}${hasDraft(s.id) ? " · unsent draft" : ""}`, draft: hasDraft(s.id), status: s.status, at: s.lastActiveAt, go: () => onPick(s.effortId, s.id) })),
    ...external.map((x) => ({ key: x.id, label: x.title, sub: `terminal · ${x.effortId ? name(x.effortId) : x.cwd}`, status: x.live ? x.status : "parked" as Status, at: x.lastActiveAt, go: () => onPick(x.effortId ?? TERMINAL, x.id) })),
  ];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = rows
    .filter((r) => words.every((w) => `${r.label} ${r.sub}`.toLowerCase().includes(w)))
    // With nothing typed, sessions holding unsent text come first, so ⌘K finds where you were typing.
    .sort((a, b) => (words.length ? 0 : Number(!!(b as any).draft) - Number(!!(a as any).draft)) || RANK[b.status as Status] - RANK[a.status as Status] || String((b as any).at ?? "").localeCompare(String((a as any).at ?? "")))
    .slice(0, 12);
  return html`
    <div class="overlay" onClick=${onClose}>
      <div class="finder" role="dialog" aria-modal="true" aria-label="Find" onClick=${(e: Event) => e.stopPropagation()}>
        <input ref=${input} aria-label="Find an effort or session" placeholder="Find an effort or session (⌘K)" value=${q}
          role="combobox" aria-expanded="true" aria-controls="finder-hits" aria-activedescendant=${hits[i] ? `hit-${i}` : undefined}
          onInput=${(e: any) => { setQ(e.target.value); setI(0); }}
          onKeyDown=${(e: KeyboardEvent) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(i + 1, hits.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(i - 1, 0)); }
            if (e.key === "Enter") hits[i]?.go();
            if (e.key === "Tab") e.preventDefault();
          }} />
        <div id="finder-hits" role="listbox" aria-label="Matches">
          ${hits.map((h, n) => html`<div id=${`hit-${n}`} role="option" aria-selected=${n === i} class=${`hit ${n === i ? "sel" : ""}`} onMouseEnter=${() => setI(n)} onClick=${h.go}><${Signal} status=${h.status} /><span class="label">${h.label}</span>${(h as any).draft && html`<${DraftMark} />`}<span class="muted">${h.sub}</span></div>`)}
        </div>
        ${hits.length === 0 && html`<div class="muted pad" role="status">Nothing matches “${q}”.</div>`}
      </div>
    </div>`;
}

// Earlier scheduled runs folded into one row (see foldScheduledRuns), with their own rows grouped inside.
type Fold = { fold: Item[]; runs: number; groups: (Item | Item[])[] };
type Group = Item | Item[] | Fold;

function groupTools(items: Item[]): Group[] {
  const out: Group[] = [];
  for (const it of foldScheduledRuns(items)) {
    const last = out[out.length - 1];
    if ("fold" in it) out.push({ ...it, groups: toolRuns(it.fold) });
    else if (it.kind === "tool" && Array.isArray(last)) last.push(it);
    else out.push(it.kind === "tool" ? [it] : it);
  }
  return out;
}

function toolRuns(items: Item[]): (Item | Item[])[] {
  const out: (Item | Item[])[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.kind === "tool" && Array.isArray(last)) last.push(it);
    else out.push(it.kind === "tool" ? [it] : it);
  }
  return out;
}

const groupKey = (g: Group) => Array.isArray(g) ? g[0].id : "fold" in g ? `fold-${g.fold[0].id}` : g.id;

// Its rows are drawn only once it's opened, so a long night of checks costs nothing until then.
function ScheduledFold({ fold, draw }: { fold: Fold; draw: (g: Item | Item[]) => unknown }) {
  const [open, setOpen] = useState(false);
  const first = fold.fold[0], last = fold.fold.filter((i) => i.scheduled).pop() ?? first;
  const at = (ts: string) => {
    const d = new Date(ts);
    return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };
  return html`<details class="scheduled-runs" onToggle=${(e: Event) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
    <summary>${fold.runs} earlier scheduled run${fold.runs > 1 ? "s" : ""}<span class="muted"> · ${fold.runs > 1 ? `${at(first.ts)} to ${at(last.ts)}` : at(first.ts)}</span></summary>
    ${open && html`<div class="runs">${fold.groups.map(draw)}</div>`}
  </details>`;
}

// A component that redraws only when its props change, compared one by one, like React's memo.
// preact/compat has memo, but would bring all of compat along for it.
const shallowSame = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
function memo<P extends object>(view: (p: P) => unknown, same: (a: P, b: P) => boolean = shallowSame as any) {
  return class extends Component<P> {
    shouldComponentUpdate(next: P) { return !same(this.props, next); }
    render(p: P) { return view(p) as any; }
  };
}

// The time beside each message. The first message of each day adds the date, unless the thread is
// all today. An agent reply in the same minute as the agent reply before it is listed in repeats:
// where times always show (a phone), it's left blank so the column isn't the same time over and over.
function messageTimes(items: Item[]) {
  const out = new Map<string, string>(), repeats = new Set<string>();
  const today = new Date().toDateString();
  let day = "", agentAt = "";
  for (const it of items) {
    if (it.superseded || !["user", "answer", "assistant", "peer"].includes(it.kind)) continue;
    const d = new Date(it.ts);
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const date = d.toDateString() === day ? ""
      : d.toDateString() === today ? (day ? "Today" : "")
      : d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
    day = d.toDateString();
    const mine = it.kind === "user" && !it.scheduled || it.kind === "answer";
    out.set(it.id, date ? `${date}\n${time}` : time);
    if (!date && !mine && time === agentAt) repeats.add(it.id);
    agentAt = mine ? "" : time;
  }
  return { times: out, repeats };
}

const sent = (item: Item, time?: string, repeat?: boolean) => time === undefined ? null
  : html`<time class=${repeat ? "sent repeat" : "sent"} datetime=${item.ts} title=${new Date(item.ts).toLocaleString()}><span>${time}</span></time>`;

// A long message, usually a paste, shows its first lines until it's opened, so it doesn't fill the thread.
function UserText({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const body = useMemo(() => md(text, true, true), [text]);
  const long = isLong(text);
  const lines = lineCount(text);
  return html`<div class=${long && !all ? "folded-text" : undefined} dangerouslySetInnerHTML=${body}></div>${long && html`
    <button class="link show-all" aria-expanded=${all} onClick=${() => setAll(!all)}>${all ? "Show less" : lines > 1 ? `Show all ${lines} lines` : "Show all"}</button>`}`;
}

function PeerFrom({ id }: { id?: string }) {
  const full = id ? titles[id] : undefined;
  const from = peerFrom(id, full);
  return html`<div class="from" title=${full}><span class="who">From ${from.name}</span><span class="id">· ${from.short}</span></div>`;
}

// Each streamed token redraws the thread, but the items it didn't touch keep their identity, so
// their rows are skipped. A peer row always redraws, since it shows the sender's current title.
const Row = memo(RowView, (a, b) => shallowSame(a, b) && a.item.kind !== "peer");
function RowView({ item, actions, sessionId, thinking, time, repeat }: { item: Item; actions?: (item: Item) => unknown; sessionId?: string; thinking?: boolean; time?: string; repeat?: boolean }) {
  if (item.superseded) return null;
  switch (item.kind) {
    case "user": {
      // A scheduled prompt is the same text each run, so it shows as one line, not as something you typed.
      if (item.scheduled) return html`<div class="msg-row"><details class="scheduled-prompt" data-item=${item.id}>
          <summary>Scheduled prompt #${item.scheduled}<span class="muted"> · ${previewLine(item.text ?? "", 100)}</span></summary>
          <div class="md" dangerouslySetInnerHTML=${md(item.text, true, true)}></div>
        </details>${sent(item, time, repeat)}</div>`;
      const pics = sessionId && item.images ? Array.from({ length: item.images }, (_, n) => `/api/sessions/${sessionId}/image?item=${encodeURIComponent(item.id)}&n=${n}`) : [];
      const bubble = html`<div class="msg user" data-item=${item.id}>
        ${pics.length > 0 && html`<div class="pictures">${pics.map((src, n) => html`<button class="picture" title="View larger" aria-label=${`View image ${n + 1}`} onClick=${(e: MouseEvent) => openImage(src, e.currentTarget as HTMLElement)}><img src=${src} alt=${`Image ${n + 1}`} loading="lazy" /></button>`)}</div>`}
        <${UserText} text=${item.text} />
      </div>`;
      return html`<div class="user-turn"><div class="turn-side">${sent(item, time, repeat)}${actions?.(item)}</div>${bubble}</div>`;
    }
    case "answer": return html`<div class="user-turn"><div class="turn-side">${sent(item, time, repeat)}</div><div class="msg user answer" data-item=${item.id}>${item.text?.includes(AUTO_MARK) && html`<div class="auto-answered">Auto-answered by Switchyard</div>`}${item.question
      ? html`<details class="answer-to"><summary title="Show the question again"><span>Answered<span class="q">: ${item.detail}</span></span></summary>
          <div class="asked"><${Question} text=${item.question} />${item.choices && html`<ul class="asked-choices">${item.choices.map((c) => html`<li class=${c === item.text ? "picked" : ""}>${choiceLabel(c).label}${choiceLabel(c).recommended ? " (recommended)" : ""}</li>`)}</ul>`}</div>
        </details>`
      : html`<div class="answer-to muted" title=${item.detail}>Answered: ${item.detail}</div>`}<div dangerouslySetInnerHTML=${md(item.text, true, true)}></div></div></div>`;
    case "assistant": return html`<div class="msg-row">${item.streaming
      ? html`<div class="msg assistant streaming" dangerouslySetInnerHTML=${md(item.text, false)}></div>`
      : html`<div class="msg assistant"><div dangerouslySetInnerHTML=${md(item.text, true)}></div></div>`}${sent(item, time, repeat)}</div>`;
    case "peer": return html`<div class="msg-row"><div class="msg peer"><${PeerFrom} id=${item.name} /><div dangerouslySetInnerHTML=${md(item.text)}></div></div>${sent(item, time, repeat)}</div>`;
    // Only the latest reasoning of a working session is in progress; the rest already happened.
    case "reasoning": return html`<details class="reasoning"><summary>${thinking ? "Thinking…" : "Thought"}</summary><div dangerouslySetInnerHTML=${md(item.text)}></div></details>`;
    case "subagent": return html`<div class="line"><${Signal} status=${item.status === "ok" ? "idle" : item.status === "error" ? "failed" : "running"} /> ${item.agentId && sessionId ? html`<button class="link" title="Read what this sub-agent did" onClick=${() => openAgent(sessionId, item.agentId!)}><b>${item.name}</b></button>` : html`<b>${item.name}</b>`} <span class="muted">${item.detail ?? ""}</span>${item.text ? (item.status === "error"
      ? html`<div class="err">${item.text}</div>`
      : html`<details class="sub-report"><summary>Report</summary><div class="md" dangerouslySetInnerHTML=${md(item.text)}></div></details>`) : null}</div>`;
    case "shell": return html`
      <div class="shell-run" data-item=${item.id}>
        <div class="shell-head"><${Signal} status=${item.status === "running" ? "running" : item.status === "error" ? "failed" : "idle"} /><code>$ ${item.detail}</code>
          <span class="muted">${item.status === "running" ? "running…" : item.exitCode != null ? `exit ${item.exitCode}` : item.status === "error" ? "failed" : ""}</span></div>
        ${item.text ? html`<pre>${item.text}</pre>` : null}
      </div>`;
    case "notice": return html`<div class=${`line notice ${item.status === "error" ? "err" : ""}`}>${item.canvas && sessionId
      ? html`<button class="link" title="Show this canvas" onClick=${() => focusCanvas(sessionId, item.canvas!)}>${item.name ?? "Canvas"}</button> `
      : item.url ? html`<a href=${item.url} target="_blank">${item.name ?? "Canvas"}</a> ` : null}${item.text}</div>`;
    default: return null;
  }
}

// Grouping makes a new array on every update, so compare the calls in it.
const ToolGroup = memo(ToolGroupView, (a, b) => a.tools.length === b.tools.length && a.tools.every((t, i) => t === b.tools[i]));
function ToolGroupView({ tools }: { tools: Item[] }) {
  const running = tools.filter((t) => t.status === "running").length;
  const failed = tools.filter((t) => t.status === "error").length;
  const last = tools[tools.length - 1];
  return html`
    <details class="tools">
      <summary>
        <${Signal} status=${running ? "running" : failed ? "failed" : "idle"} />
        ${tools.length} tool call${tools.length > 1 ? "s" : ""}${failed ? `, ${failed} failed` : ""}
        <span class="muted"> · ${last.name}: ${last.detail}</span>
      </summary>
      ${tools.map((t) => html`
        <details class="tool">
          <summary><${Signal} status=${t.status === "running" ? "running" : t.status === "error" ? "failed" : "idle"} /> <b>${t.name}</b> <span class="muted">${t.detail}</span></summary>
          ${t.text ? html`<pre>${t.text}</pre>` : html`<div class="muted pad">No output yet.</div>`}
        </details>`)}
    </details>`;
}

/**
 * A question reads as a message. A short opening line set apart by a blank line, or a question
 * that is only that line, keeps the card's heading look.
 */
function Question({ text }: { text: string }) {
  const [head, ...rest] = text.trim().split(/\n\s*\n/);
  const titled = !head.includes("\n") && head.length <= 120 && !/^\s*([-*+]\s|[>#|]|\d+[.)]\s|```)/.test(head);
  return html`
    ${titled && html`<div class="card-title" dangerouslySetInnerHTML=${md(head)}></div>`}
    ${(!titled || rest.length > 0) && html`<div class="msg question" dangerouslySetInnerHTML=${{ __html: markVerdict(md(titled ? rest.join("\n\n") : text, true, true).__html) }}></div>`}`;
}

// The agent waits on a question until it's answered, and messages sent meanwhile wait behind it, so
// putting one off has to be an answer: it frees the agent to carry on and ask again later.
const askLater = (notes: string) =>
  `Ask me later: carry on with anything that doesn't depend on this, then ask again once that's done.${notes.trim() ? ` My thinking so far: ${notes.trim()}` : ""}`;

/** For a question that passes on one from a session this one started: whose, and buttons for that session's canvases, shown in this session's pane. */
function RelayNote({ p, sessionId, canvases }: { p: Pending; sessionId: string; canvases: Canvas[] }) {
  const from = [...new Set(p.relays?.map((r) => r.sessionId))];
  if (!from.length) return null;
  return html`<div class="relay-note">Passed on from ${from.map((id, n) => html`${n ? ", " : ""}<b>${sessionTitle(id)}</b>`)}${canvases.some((c) => c.from && from.includes(c.from)) ? ":" : ""}
    ${canvases.filter((c) => c.from && from.includes(c.from)).map((c) => html` <button type="button" class="link" title="Show it beside this question" onClick=${() => focusCanvas(sessionId, c.instanceId)}>▦ ${c.title}</button>`)}</div>`;
}

function PendingCard({ p, docked, note, onAnswer }: { p: Pending; docked?: boolean; note?: unknown; onAnswer: (r: unknown) => void }) {
  const [text, setText] = useState("");
  const answer = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // With choices the card itself takes focus, so number keys pick one; otherwise the answer box does.
  const focusCard = () => (p.kind === "ask" && p.choices?.length ? card.current : answer.current)?.focus();
  // Take focus when the question arrives, but not out from under someone typing elsewhere.
  useEffect(() => {
    if (docked) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.matches("input, textarea, select")) focusCard();
  }, []);
  const [form, setForm] = useState<Record<string, unknown>>({});
  if (p.kind === "permission" && p.permission) {
    const v = p.permission;
    return html`
      <div class="card permission" role="group" aria-label=${`Permission: ${v.title}`}>
        <div class="card-title">${v.title}</div>
        ${v.intention && html`<div class="muted">${v.intention}</div>`}
        ${v.command && html`<pre>${v.command}</pre>`}
        ${v.paths?.map((path) => html`<code>${path}</code>`)}
        ${v.url && html`<code>${v.url}</code>`}
        ${v.tool && !v.title.includes(v.tool) && html`<code>${v.tool}</code>`}
        ${v.args && html`<details><summary>Arguments</summary><pre>${v.args}</pre></details>`}
        ${v.diff && html`<details><summary>Changes</summary><pre>${v.diff}</pre></details>`}
        ${v.warning && html`<div class="permission-warning">${v.warning}</div>`}
        <input aria-label="What to do instead" placeholder="Note for Copilot if you deny (optional; without one the run stops)" value=${text} onInput=${(e: any) => setText(e.target.value)}
          onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && text.trim()) { e.preventDefault(); onAnswer({ choice: "deny", feedback: text }); } }} />
        <div class="actions">
          <button class="primary" onClick=${() => onAnswer({ choice: "once" })}>Allow</button>
          ${v.sessionLabel && html`<button onClick=${() => onAnswer({ choice: "session" })}>${v.sessionLabel}</button>`}
          <button class="ghost" onClick=${() => onAnswer({ choice: "deny", feedback: text || undefined })}>${text.trim() ? "Deny and tell Copilot" : "Deny"}</button>
        </div>
      </div>`;
  }
  if (p.kind === "plan") {
    return html`
      <div class="card">
        <div class="card-title">Plan ready for approval</div>
        <div class="msg" dangerouslySetInnerHTML=${md(p.planContent ?? p.question)}></div>
        <input aria-label="Feedback" placeholder="Feedback (optional)" value=${text} onInput=${(e: any) => setText(e.target.value)} />
        <div class="actions">
          ${(p.actions?.length ? p.actions : ["approve"]).map((a) => html`<button class=${a === p.recommended ? "primary" : ""} onClick=${() => onAnswer({ approved: true, selectedAction: a, feedback: text || undefined })}>${a}</button>`)}
          <button class="ghost" onClick=${() => onAnswer({ approved: false, feedback: text || undefined })}>Reject</button>
        </div>
      </div>`;
  }
  if (p.kind === "form" && p.mode === "url") {
    const safe = /^https?:\/\//i.test(p.url ?? "");
    return html`
      <div class="card">
        <${Question} text=${p.question} />
        <p>${safe ? html`<a href=${p.url} target="_blank" rel="noopener noreferrer">${p.url}</a>` : html`<code>${p.url ?? "(no address given)"}</code>`}</p>
        <div class="actions">
          <button class="primary" disabled=${!safe} onClick=${() => onAnswer({ action: "accept" })}>Done</button>
          <button class="ghost" onClick=${() => onAnswer({ action: "decline" })}>Decline</button>
        </div>
      </div>`;
  }
  if (p.kind === "form") {
    const props = Object.entries<any>(p.schema?.properties ?? {});
    const choicesOf = (f: any): { value: string; label: string }[] | undefined => {
      const list = f.enum ?? f.oneOf?.map((o: any) => o.const) ?? f.anyOf?.map((o: any) => o.const);
      return list?.map((v: string, i: number) => ({ value: v, label: f.enumNames?.[i] ?? f.oneOf?.[i]?.title ?? f.anyOf?.[i]?.title ?? v }));
    };
    // Lists of anything but fixed choices can't be filled in here, so the form can't be submitted.
    const unsupported = props.some(([, f]) => f.type === "array" && !choicesOf(f.items ?? {}));
    const toggle = (key: string, v: string, on: boolean) => {
      const was = Array.isArray(form[key]) ? (form[key] as string[]) : [];
      setForm({ ...form, [key]: on ? [...was, v] : was.filter((x) => x !== v) });
    };
    return html`
      <div class="card">
        <${Question} text=${p.question} />
        ${props.map(([key, f]) => f.type === "array" ? html`
          <fieldset class="field"><legend>${f.title ?? key}</legend>
            ${choicesOf(f.items ?? {})?.map((c) => html`<label class="check"><input type="checkbox" onChange=${(e: any) => toggle(key, c.value, e.target.checked)} /> ${c.label}</label>`)
              ?? html`<span class="muted">Switchyard can't fill in this kind of field. Decline, or answer in a terminal.</span>`}
            ${f.description && html`<small class="muted">${f.description}</small>`}
          </fieldset>` : html`
          <label class="field"><span>${f.title ?? key}</span>
            ${f.enum || f.oneOf
              ? html`<select onChange=${(e: any) => setForm({ ...form, [key]: e.target.value })}>
                  <option value="">—</option>
                  ${(f.enum ?? f.oneOf.map((o: any) => o.const)).map((v: string, i: number) => html`<option value=${v}>${f.enumNames?.[i] ?? f.oneOf?.[i]?.title ?? v}</option>`)}
                </select>`
              : f.type === "boolean"
                ? html`<input type="checkbox" onChange=${(e: any) => setForm({ ...form, [key]: e.target.checked })} />`
                : html`<input type=${f.type === "number" || f.type === "integer" ? "number" : "text"} placeholder=${f.description ?? ""} onInput=${(e: any) => setForm({ ...form, [key]: f.type === "number" || f.type === "integer" ? Number(e.target.value) : e.target.value })} />`}
            ${f.description && html`<small class="muted">${f.description}</small>`}
          </label>`)}
        <div class="actions">
          <button class="primary" disabled=${unsupported} onClick=${() => onAnswer({ action: "accept", content: form })}>Submit</button>
          <button class="ghost" onClick=${() => onAnswer({ action: "decline" })}>Decline</button>
        </div>
      </div>`;
  }
  const choices = p.choices ?? [];
  const labels = unmarked(choices.map((c) => choiceLabel(c).label));
  // The message box shows a docked question whole, with its choices, so the thread doesn't repeat it.
  if (docked) return null;
  const keys = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onAnswer({ answer: askLater(text), wasFreeform: true }); return; }
    if (e.target === answer.current) return;
    const i = choiceForKey(e.key, choices.length);
    if (i !== undefined) { e.preventDefault(); onAnswer({ answer: choices[i], wasFreeform: false }); return; }
    // Typing anywhere else on the card starts a written answer.
    if (e.key.length === 1 && e.key !== " " && !(e.target instanceof HTMLButtonElement && e.key === "Enter")) answer.current?.focus();
  };
  return html`
    <div class="card ask" ref=${card} tabIndex="-1" role="group" aria-label=${`Question: ${p.question}`} onKeyDown=${keys}>
      <${Question} text=${p.question} />
      ${note}
      ${p.fallback && html`<div class="fallback-note">${fallbackLine(p.fallback)}</div>`}
      ${choices.length ? html`<div class="choices">${choices.map((c, i) => {
        const { recommended } = choiceLabel(c);
        const label = labels[i];
        return html`<button class=${recommended ? "recommended" : ""} onClick=${() => onAnswer({ answer: c, wasFreeform: false })}>
          ${i < 9 && !TOUCH && html`<kbd aria-hidden="true">${i + 1}</kbd>`}<span class="choice-label">${label}</span>${recommended && html`<span class="rec-tag">Recommended</span>`}
        </button>`;
      })}</div>` : null}
      ${p.allowFreeform !== false && html`
        <form onSubmit=${(e: Event) => { e.preventDefault(); if (text.trim()) onAnswer({ answer: text, wasFreeform: true }); }}>
          <input ref=${answer} aria-label="Your answer" placeholder="Your answer" value=${text} onInput=${(e: any) => setText(e.target.value)} />
        </form>`}
      <div class="small-text muted">${choices.length && !TOUCH ? `${choices.length > 1 ? `1–${Math.min(choices.length, 9)} pick` : "1 picks"} a choice · ` : ""}<button type="button" class="link" aria-keyshortcuts="Escape" title="Tell the agent to carry on and ask again later" onClick=${() => onAnswer({ answer: askLater(text), wasFreeform: true })}>Ask me later</button>${TOUCH ? "" : " (Esc)"}</div>
    </div>`;
}

interface ModelInfo { id: string; name: string; efforts: string[]; defaultEffort?: string; longContext: boolean }
interface Choice { model?: string; effort?: string; context?: string }
let catalog: Promise<{ models: ModelInfo[]; defaults?: Choice }> | undefined;
const loadCatalog = (): Promise<{ models: ModelInfo[]; defaults?: Choice }> => (catalog ??= api("GET", "models").catch(() => ({ models: [] })));

// Mirrors fitEffort in broker/models.ts, so the picker shows what the session will really get.
const fitEffort = (m: ModelInfo | undefined, wanted?: string) =>
  !m?.efforts.length ? undefined : wanted && m.efforts.includes(wanted) ? wanted : m.defaultEffort ?? (m.efforts.includes("high") ? "high" : m.efforts[m.efforts.length - 1]);

/** One button naming the model, effort and context in use; it opens a small panel to change them. */
// A select with its arrow drawn as its own element. A phone browser can leave the theme's
// background-image arrow off a select (while drawing it on button.choice), leaving an empty gap.
function Select({ children, ...props }: any) {
  return html`<span class="select-wrap"><select ...${props}>${children}</select><svg class="select-arrow" aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 6 8 10.5 12.5 6" /></svg></span>`;
}

function ModelPicker({ value, onChange }: { value: Choice; onChange: (c: Choice) => void }) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [open, setOpen] = useState<{ left: number; bottom: number } | false>(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { loadCatalog().then((c) => setModels(c.models)); }, []);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLElement>(".picker select")?.focus();
    const outside = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [!!open]);
  const model = models.find((m) => m.id === value.model);
  const pick = (id: string) => {
    const m = models.find((x) => x.id === id);
    onChange({ model: id, effort: fitEffort(m, value.effort), context: m?.longContext ? value.context : undefined });
  };
  // Opens upward from the composer, fixed to the viewport so no pane's overflow can clip it.
  const toggle = (ev: MouseEvent) => {
    if (open) return setOpen(false);
    const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setOpen({ left: Math.max(8, Math.min(b.left, window.innerWidth - 300)), bottom: window.innerHeight - b.top + 6 });
  };
  // Short enough to sit on one row with Send; the full wording is in the tooltip.
  const label = [value.model ? model?.name ?? value.model : "Model", value.effort, value.context === "long_context" && "long"].filter(Boolean).join(" · ");
  const full = [model?.name ?? value.model, value.effort && `${value.effort} effort`, value.context === "long_context" ? "long context" : "standard context"].filter(Boolean).join(", ");
  const segment = (legend: string, options: [string, string][], current: string, set: (v: string) => void) => html`
    <fieldset class="seg"><legend>${legend}</legend>
      ${options.map(([v, text]) => html`<button type="button" class=${v === current ? "on" : ""} aria-pressed=${v === current} onClick=${() => set(v)}>${text}</button>`)}
    </fieldset>`;
  return html`
    <div class="picker-wrap" ref=${wrap}>
      <button ref=${button} class="choice" onClick=${toggle} aria-haspopup="dialog" aria-expanded=${!!open} title=${`${full}. Click to change.`} aria-label=${`Model: ${full}`}>
        <span class="choice-label">${label}</span>
      </button>
      ${open && html`
        <div class="picker" role="dialog" aria-label="Model, effort and context" style=${`left:${open.left}px;bottom:${open.bottom}px`}>
          <label class="field"><span>Model</span>
            <${Select} value=${value.model ?? ""} onChange=${(e: any) => pick(e.target.value)}>
              ${!model && html`<option value="">${value.model ?? "Choose a model"}</option>`}
              ${models.map((m) => html`<option value=${m.id}>${m.name}</option>`)}
            <//>
          </label>
          ${model && model.efforts.length > 0 && segment("Reasoning effort", model.efforts.map((x) => [x, x]), value.effort ?? "", (x) => onChange({ ...value, effort: x }))}
          ${model?.longContext && segment("Context", [["default", "Standard"], ["long_context", "Long"]], value.context === "long_context" ? "long_context" : "default", (x) => onChange({ ...value, context: x === "long_context" ? "long_context" : undefined }))}
        </div>`}
    </div>`;
}

const CHOICE_KEY = "switchyard:choice";
interface Picture { name: string; mimeType: string; data: string; url: string }
interface Outgoing_ { prompt: string; images: { name: string; mimeType: string; data: string }[]; delivery: "next" | "after"; agentMode: string; choice: Choice }

const readImage = (file: File): Promise<Picture> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => { const url = String(r.result); resolve({ name: file.name || "pasted image", mimeType: file.type, data: url.slice(url.indexOf(",") + 1), url }); };
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});

type Command = { name: string; aliases: string[]; description: string; kind: string; hint?: string; choices: { name: string; description: string }[]; duringRun: boolean };
// schedules marks the list a ScheduleMark opened, so a second click on the mark can hide it.
type CommandResult = (
  | { kind: "text"; text: string; markdown?: boolean; prefill?: string; error?: boolean }
  | { kind: "choose"; command: string; title: string; options: { name: string; description: string }[] }
) & { schedules?: boolean };
type Suggestion = { label: string; hint?: string; description: string; tag?: string; fill: string; command?: Command };
type Ran = { kind: string; text?: string; prefill?: string } | CommandResult;
// What a command's reply leaves for the message box to show: sent and closed replies only carry a notice.
const shownResult = (r: Ran | null | undefined): CommandResult | null =>
  !r ? null : r.kind === "sent" || r.kind === "closed" ? (r.text ? { kind: "text", text: r.text } : null) : r as CommandResult;
// A command typed into the new-session box runs in the session it creates; its result waits here for that session's box.
const handedResults = new Map<string, CommandResult>();

// The marker on a session with /every or /after prompts shows what a bare /every shows, in that
// session's message box, opening the session first when it's clicked in the list. Clicking it
// again while that list shows hides it.
const showSchedules = (sessionId: string) => api("POST", `sessions/${sessionId}/command`, { name: "every", input: "" })
  .then((r: Ran) => shownResult(r), (e: any): CommandResult => ({ kind: "text", text: e.message.replace(/^Request \S+ failed with message: /, ""), error: true }))
  .then((shown) => {
    if (!shown) return;
    handedResults.set(sessionId, { ...shown, schedules: true });
    window.dispatchEvent(new CustomEvent("switchyard:result", { detail: { sessionId } }));
  });
// Sessions whose message box shows the list a ScheduleMark opened.
const schedulesShown = new Set<string>();
const setSchedulesShown = (sessionId: string, shown: boolean) => {
  if (schedulesShown.has(sessionId) === shown) return;
  if (shown) schedulesShown.add(sessionId); else schedulesShown.delete(sessionId);
  window.dispatchEvent(new CustomEvent("switchyard:schedules", { detail: { sessionId } }));
};

/** Where a cloud session runs, linking to its task on GitHub once there is one. */
function RemoteLink({ r }: { r: Remote }) {
  const label = html`<${CloudShape} class="cloud-icon" />Cloud<span class="muted">${r.repo}${r.ended ? " · sandbox deleted" : ""}</span>`;
  const title = r.ended ? `Ran in a Copilot cloud sandbox on ${r.repo}, deleted when the session closed.` : `Runs in a Copilot cloud sandbox on ${r.repo}, not on this Mac.`;
  return r.url
    ? html`<a class="cloud-link" href=${r.url} target="_blank" rel="noopener noreferrer" title=${`${title} Opens its task on GitHub.`}>${label}</a>`
    : html`<span class="cloud-link" title=${title}>${label}</span>`;
}

// Running tasks first, then the latest finished ones, so old tasks don't crowd the header.
const cloudLinks = (s: Session): CloudTask[] => {
  const all = [...(s.cloud ?? [])].reverse();
  return [...all.filter((c) => c.running), ...all.filter((c) => !c.running)].slice(0, Math.max(3, cloudRunning(s)));
};

function ScheduleMark({ s, compact, onOpen }: { s: Session; compact?: boolean; onOpen?: () => void }) {
  const n = s.schedules ?? 0;
  const label = `${n} scheduled prompt${n === 1 ? "" : "s"}`;
  const [shown, setShown] = useState(() => schedulesShown.has(s.id));
  useEffect(() => {
    setShown(schedulesShown.has(s.id));
    const changed = (e: Event) => { if ((e as CustomEvent).detail.sessionId === s.id) setShown(schedulesShown.has(s.id)); };
    window.addEventListener("switchyard:schedules", changed);
    return () => window.removeEventListener("switchyard:schedules", changed);
  }, [s.id]);
  const click = (ev: MouseEvent) => {
    ev.stopPropagation();
    if (shown) { window.dispatchEvent(new CustomEvent("switchyard:hide-schedules", { detail: { sessionId: s.id } })); return; }
    onOpen?.();
    showSchedules(s.id);
  };
  return html`<button class="ghost small sched" aria-label=${`${label}: list or stop them`} aria-expanded=${shown ? "true" : "false"}
      title=${`${label} (/every, /after)${s.live ? "" : ". They run only while the session is live."} ${shown ? "Click to hide the list." : "Click to list them and stop one."}`} onClick=${click}>⏱ ${n}${compact ? "" : " scheduled"}</button>`;
}

const commandLists = new Map<string, Promise<Command[]>>();
// The source is a session ("sessions/<id>"), or an effort ("efforts/<id>") for a session not started yet.
const loadCommands = (source: string) => {
  let list = commandLists.get(source);
  if (!list) {
    list = api("GET", `${source}/commands`);
    commandLists.set(source, list);
    // An effort borrows its list, which improves once a session there has run, so it isn't kept.
    list.then(() => source.startsWith("efforts/") && commandLists.delete(source), () => commandLists.delete(source));
  }
  return list;
};
const findCommand = (commands: Command[], word: string) => {
  const w = word.toLowerCase();
  return commands.find((c) => [c.name, ...c.aliases].some((n) => n.toLowerCase() === w));
};

function Composer({ sessionId, effortId, busy, onSend, onCommand, onStop, placeholder, choice, onChoice, remember, question, questionNote, onAnswer }: { sessionId?: string; effortId?: string; busy: boolean; onSend: (m: Outgoing_) => Promise<boolean>; onCommand?: (name: string, input: string, agentMode: string, choice: Choice) => Promise<Ran>; onStop?: () => void; placeholder?: string; choice?: Choice; onChoice?: (c: Choice) => void; remember?: boolean; question?: Pending; questionNote?: unknown; onAnswer?: (r: { answer: string; wasFreeform: boolean; attachments?: { name: string; mimeType: string; data: string }[] }) => Promise<boolean> }) {
  const [text, setText] = useState(() => (sessionId && drafts.get(sessionId)) || localStorage.getItem(draftKey(sessionId)) || "");
  useEffect(() => { text ? localStorage.setItem(draftKey(sessionId), text) : localStorage.removeItem(draftKey(sessionId)); }, [text]);
  const asPicture = (i: { name: string; mimeType: string; data: string }): Picture => ({ ...i, url: `data:${i.mimeType};base64,${i.data}` });
  const [pictures, setPictures] = useState<Picture[]>(() => (sessionId && draftPictures.get(sessionId)?.map(asPicture)) || []);
  const [pastes, setPastes] = useState<Paste[]>(() => (sessionId && drafts.get(sessionId) ? [] : JSON.parse(localStorage.getItem(pastesKey(sessionId)) ?? "[]")));
  useEffect(() => {
    // A paste too big for the browser's storage still sends; it just won't survive a reload, so
    // Switchyard won't reload for an update while it's there.
    const key = pastesKey(sessionId);
    try {
      pastes.length ? localStorage.setItem(key, JSON.stringify(pastes)) : localStorage.removeItem(key);
      hold(key, false);
    } catch { hold(key, true, "a paste is too big to keep across a reload"); }
  }, [pastes]);
  const drafted = useRef(sessionId ? hasDraft(sessionId) : false);
  useEffect(() => {
    if (!sessionId || drafted.current === hasDraft(sessionId)) return;
    drafted.current = !drafted.current;
    dispatchEvent(new Event(DRAFTS_CHANGED));
  }, [text, pastes]);
  // Pictures are saved like text, unless a queued message or rewind handed this box its draft.
  const picturesKey = `switchyard:pictures:${sessionId ?? "new"}`;
  const [restorePictures] = useState(() => !(sessionId && drafts.get(sessionId)));
  const [picturesLoaded, setPicturesLoaded] = useState(!restorePictures);
  useEffect(() => {
    if (!restorePictures) return;
    let live = true;
    loadPictures(picturesKey).then((saved) => {
      if (!live) return;
      if (saved.length) setPictures((cur) => [...saved.map(asPicture), ...cur.filter((p) => !saved.some((s) => s.name === p.name))]);
      setPicturesLoaded(true);
    });
    return () => { live = false; };
  }, []);
  const pictureSaves = useRef(0);
  useEffect(() => {
    if (!picturesLoaded) return;
    const save = ++pictureSaves.current;
    hold(picturesKey, true, "a picture is still saving");
    savePictures(picturesKey, pictures).then(() => { if (save === pictureSaves.current) hold(picturesKey, false); }, () => {});
  }, [pictures, picturesLoaded]);
  useEffect(() => () => { hold(picturesKey, false); hold(pastesKey(sessionId), false); }, []);
  const [openPaste, setOpenPaste] = useState<number | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    drafts.delete(sessionId);
    draftPictures.delete(sessionId);
    const take = (e: Event) => {
      if ((e as CustomEvent).detail.sessionId !== sessionId) return;
      const draft = drafts.get(sessionId) ?? "";
      const back = (draftPictures.get(sessionId) ?? []).map(asPicture);
      drafts.delete(sessionId);
      draftPictures.delete(sessionId);
      setText((cur) => (cur.trim() ? `${draft}\n\n${cur}` : draft));
      if (back.length) setPictures((cur) => [...back, ...cur]);
      box.current?.focus();
    };
    const handed = (e: Event) => {
      if ((e as CustomEvent).detail.sessionId !== sessionId || !handedResults.has(sessionId)) return;
      setResult(handedResults.get(sessionId)!);
      handedResults.delete(sessionId);
      requestAnimationFrame(() => resultBox.current?.querySelector<HTMLElement>(".command-options button")?.focus());
    };
    window.addEventListener("switchyard:draft", take);
    window.addEventListener("switchyard:result", handed);
    return () => { window.removeEventListener("switchyard:draft", take); window.removeEventListener("switchyard:result", handed); };
  }, [sessionId]);
  const [sending, setSending] = useState(false);
  // Slash commands, as in the CLI: suggestions while you type the name, the argument hint after it.
  const [commands, setCommands] = useState<Command[] | null>(null);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [result, setResult] = useState<CommandResult | null>(() => {
    const handed = sessionId ? handedResults.get(sessionId) ?? null : null;
    if (sessionId) handedResults.delete(sessionId);
    return handed;
  });
  useEffect(() => { if (sessionId) setSchedulesShown(sessionId, !!result?.schedules); }, [sessionId, result]);
  useEffect(() => {
    const hide = (e: Event) => { if ((e as CustomEvent).detail.sessionId === sessionId) setResult((cur) => (cur?.schedules ? null : cur)); };
    window.addEventListener("switchyard:hide-schedules", hide);
    return () => {
      window.removeEventListener("switchyard:hide-schedules", hide);
      if (sessionId) setSchedulesShown(sessionId, false);
    };
  }, [sessionId]);
  // Esc twice stops the agent, like the CLI's Esc. A press that closes something doesn't count, so
  // dismissing a list and pressing Esc once more can't stop a run by accident.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!busy || !onStop) return;
    const keys = (e: KeyboardEvent) => { if (shortcutFor(e, false) === "stop") { e.preventDefault(); setArmed(false); onStop(); } };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [busy, onStop]);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 1500);
    return () => clearTimeout(t);
  }, [armed]);
  useEffect(() => { if (!busy) setArmed(false); }, [busy]);
  const source = sessionId ? `sessions/${sessionId}` : effortId && onCommand ? `efforts/${effortId}` : null;
  const slash = source ? text.match(/^\/(\S*)(?:\s([\s\S]*))?$/) : null;
  const [models, setModels] = useState<ModelInfo[]>([]);
  useEffect(() => {
    if (!slash || commands) return;
    loadCommands(source!).then(setCommands, () => {});
    loadCatalog().then((c) => setModels(c.models));
  }, [!!slash]);
  let suggestions: Suggestion[] = [];
  let usage: Command | undefined;
  if (slash && commands && dismissed !== text) {
    const word = slash[1].toLowerCase();
    if (slash[2] === undefined) {
      const starts = commands.filter((c) => [c.name, ...c.aliases].some((n) => n.toLowerCase().startsWith(word)));
      const contains = word ? commands.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(word)) : [];
      suggestions = [...starts, ...contains].map((c) => ({ label: `/${c.name}`, hint: c.hint, description: c.description, tag: c.kind === "skill" ? "skill" : undefined, fill: `/${c.name} `, command: c }));
    } else if ((usage = findCommand(commands, slash[1]))) {
      const arg = slash[2];
      const cmd = usage;
      // /model takes a model id, which nobody remembers; offer the picker's models, found by id or name.
      const a = arg.toLowerCase();
      const options = cmd.choices.length || !/^models?$/i.test(cmd.name)
        ? cmd.choices.filter((c) => c.name.toLowerCase().startsWith(a))
        : models.map((m) => ({ name: m.id, description: m.name })).filter((c) => `${c.name} ${c.description}`.toLowerCase().includes(a));
      if (!/\s/.test(arg)) suggestions = options.filter((c) => c.name !== arg).map((c) => ({ label: c.name, description: c.description, fill: `/${cmd.name} ${c.name} ` }));
    }
  }
  const sel = Math.min(pick, suggestions.length - 1);
  const listId = `slash-${sessionId ?? effortId}`;
  useEffect(() => { document.getElementById(`${listId}-${sel}`)?.scrollIntoView({ block: "nearest" }); }, [sel, suggestions.length]);
  const [agentMode, setAgentMode] = useState(localStorage.getItem("switchyard:agentMode") ?? "autopilot");
  const fileInput = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const resultBox = useRef<HTMLDivElement>(null);
  // While the agent waits on a question, this box is its answer: the question and its choices sit above it and Send
  // answers. Once you start writing, the choices stay readable but can't be picked, so you can refer to
  // one in your answer and a stray tap can't send it instead.
  const asking = question && onAnswer ? question : undefined;
  const askChoices = asking?.choices ?? [];
  const freeform = asking?.allowFreeform !== false;
  const writing = !slash && (!!text.trim() || pastes.length > 0 || pictures.length > 0);
  const locked = askChoices.length > 0 && writing && freeform;
  const askLabels = unmarked(askChoices.map((c) => choiceLabel(c).label));
  // Pictures go with the answer when the question takes them; otherwise they go as a message.
  const offer = asking?.images;
  const picturesFit = !pictures.length || (!!offer && pictures.length <= offer.maxCount
    && pictures.every((p) => offer.allowedMimeTypes.includes(p.mimeType) && Math.floor(p.data.length * 3 / 4) <= offer.maxBytesPerImage));
  const answering = !!asking && freeform && !slash && picturesFit;
  const dock = useRef<HTMLDivElement>(null);
  // On a keyboard the choices take focus, so number keys pick one; a phone keeps its keyboard down.
  useEffect(() => {
    if (!asking || TOUCH) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.matches("input, textarea, select")) (askChoices.length ? dock.current : box.current)?.focus();
  }, [asking?.requestId]);
  // `clears` takes the box's text with the answer; `withPictures` takes its pictures too.
  const reply = async (answer: string, wasFreeform: boolean, clears: boolean, withPictures = false) => {
    const sent = { text, pastes, pictures: withPictures ? pictures : [] };
    if (clears) { setText(""); setPastes([]); setOpenPaste(null); setResult(null); }
    if (withPictures) setPictures([]);
    const attachments = sent.pictures.length ? sent.pictures.map(({ name, mimeType, data }) => ({ name, mimeType, data })) : undefined;
    setSending(true);
    const ok = await onAnswer!({ answer, wasFreeform, attachments });
    setSending(false);
    if (!ok && clears) {
      setText((cur) => (cur.trim() ? `${sent.text}\n\n${cur}` : sent.text));
      setPastes((cur) => [...sent.pastes, ...cur]);
      setPictures((cur) => [...sent.pictures, ...cur]);
    }
  };
  const later = () => reply(askLater(expand(text, pastes)), true, true);
  const dockKeys = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); later(); return; }
    const i = locked ? undefined : choiceForKey(e.key, askChoices.length);
    if (i !== undefined) { e.preventDefault(); reply(askChoices[i], false, false); return; }
    // Typing anywhere else on the choices starts a written answer.
    if (e.key.length === 1 && e.key !== " ") box.current?.focus();
  };
  // A new session starts from the last choice made here, or else from the CLI's settings.
  const [next, setNext] = useState<Choice>(() => JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "{}"));
  useEffect(() => {
    if (!remember) return;
    loadCatalog().then((c) => setNext((cur) => {
      const m = c.models.find((x) => x.id === cur.model);
      return m ? { model: m.id, effort: fitEffort(m, cur.effort), context: m.longContext ? cur.context : undefined } : c.defaults ?? cur;
    }));
  }, []);
  const shown = remember ? next : choice ?? {};
  // As with the CLI's /model, the model you last picked anywhere is the one new sessions start with.
  const change = (c: Choice) => {
    localStorage.setItem(CHOICE_KEY, JSON.stringify(c));
    if (remember) setNext(c);
    else onChoice?.(c);
  };
  // Like the CLI, each image leaves an [image: name] marker where it was added, so the message can
  // refer to it by position ("the second screenshot") and the agent sees where it belongs. Other
  // files and folders become their path at the cursor, as a terminal types them for the CLI. The
  // browser never sees a path, so the broker looks each one up; one it can't pin down goes in by name.
  const add = async (list: Iterable<File>, pasted = false, folders: string[] = []) => {
    const all = [...list].filter((f) => !folders.includes(f.name));
    const images = all.filter((f) => f.type.startsWith("image/"));
    const others = all.filter((f) => !f.type.startsWith("image/"));
    const quote = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
    const { paths: found } = others.length || folders.length
      ? await api("POST", "locate", { files: others.map((f) => ({ name: f.name, size: f.size, modified: f.lastModified })), folders }).catch(() => ({ paths: [] }))
      : { paths: [] };
    const names = [...others.map((f) => f.name), ...folders];
    const lost = names.filter((_, i) => !found[i]);
    if (lost.length) setResult({ kind: "text", error: true, text: `Couldn't find where ${lost.join(", ")} ${lost.length === 1 ? "is" : "are"}, so only the name went in. Swap in the full path.` });
    const paths = names.map((name, i) => quote(found[i] ?? name));
    if (!images.length && !paths.length) return;
    const read = await Promise.all(images.map(readImage));
    // Typing and other adds can land while this one waits, so names and text come from the state as
    // it is now. Preact runs these updates straight away, so `read` is named before its markers.
    setPictures((cur) => {
      // A pasted picture has no file behind it, so the browser calls every one "image.png".
      if (pasted) {
        let n = cur.filter((p) => p.name.startsWith("pasted-")).length;
        for (const p of read) p.name = `pasted-${++n}.${p.mimeType.split("/")[1]?.replace("jpeg", "jpg") ?? "png"}`;
      }
      const taken = new Set(cur.map((p) => p.name));
      for (const p of read) {
        const [, stem, ext] = p.name.match(/^(.*?)(\.[^.]*)?$/)!;
        for (let n = 2; taken.has(p.name); n++) p.name = `${stem}-${n}${ext ?? ""}`;
        taken.add(p.name);
      }
      return [...cur, ...read];
    });
    insert([...read.map((p) => `[image: ${p.name}]`), ...paths].join(" "));
  };
  // Puts a marker at the cursor with a space either side. A paste replaces the selection, as pasting
  // does, and always leaves a space after, so what's typed next doesn't run into the pasted text.
  const insert = (markers: string, pasting = false) => {
    const el = box.current;
    let caret = 0;
    setText((cur) => {
      const focused = el && document.activeElement === el;
      const at = focused ? Math.min(el.selectionStart, cur.length) : cur.length;
      const end = focused && pasting ? Math.min(el.selectionEnd, cur.length) : at;
      const before = cur.slice(0, at), after = cur.slice(end);
      const spaced = `${before && !/\s$/.test(before) ? " " : ""}${markers}${(after || pasting) && !/^\s/.test(after) ? " " : ""}`;
      caret = at + spaced.length;
      return before + spaced + after;
    });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(caret, caret); });
  };
  const pasteText = (e: ClipboardEvent) => {
    const pasted = e.clipboardData?.getData("text/plain") ?? "";
    if (!isLong(pasted)) return;
    e.preventDefault();
    const p = newPaste(pasted.replace(/\r\n?/g, "\n"), pastes);
    setPastes((cur) => [...cur, p]);
    insert(p.marker, true);
  };
  const dropPaste = (p: Paste) => {
    setPastes((cur) => cur.filter((x) => x !== p));
    setText((t) => t.replace(` ${p.marker}`, "").replace(p.marker, ""));
    if (openPaste === p.n) setOpenPaste(null);
  };
  // Back into the box as ordinary text, for when it needs editing.
  const unfoldPaste = (p: Paste) => {
    setPastes((cur) => cur.filter((x) => x !== p));
    setText((t) => expand(t, [p]));
    if (openPaste === p.n) setOpenPaste(null);
    box.current?.focus();
  };
  const remove = (p: Picture) => {
    setPictures((cur) => cur.filter((x) => x !== p));
    setText((t) => t.replace(` [image: ${p.name}]`, "").replace(`[image: ${p.name}]`, ""));
  };
  const runCommand = async (name: string, input: string) => {
    const model = /^models?$/i.test(name) ? models.find((m) => m.id === input.split(/\s/)[0]) : undefined;
    const picked = model && { model: model.id, effort: fitEffort(model, shown.effort), context: model.longContext ? shown.context : undefined };
    // Before a session exists, /model <id> only sets the picker; there's nothing to run it in yet.
    if (picked && !sessionId) {
      change(picked);
      setText("");
      setPastes([]);
      setResult({ kind: "text", text: `New sessions start with ${model.name}.` });
      return;
    }
    if (picked) localStorage.setItem(CHOICE_KEY, JSON.stringify(picked));
    setSending(true);
    try {
      const r: Ran = sessionId ? await api("POST", `sessions/${sessionId}/command`, { name, input, agentMode }) : await onCommand!(name, input, agentMode, next);
      setText(("prefill" in r && r.prefill) || "");
      setPastes([]);
      setResult(shownResult(r));
    } catch (e: any) {
      setResult({ kind: "text", text: e.message.replace(/^Request \S+ failed with message: /, ""), error: true });
    }
    setSending(false);
  };
  // The command can run for up to a minute, so the box clears at once and stays usable meanwhile.
  const runShell = async (command: string, sent: { text: string; pastes: Paste[] }) => {
    if (!sessionId) { setResult({ kind: "text", error: true, text: "! runs a shell command in a session. Start the session with a message first, or open one." }); return; }
    if (!command) { setResult({ kind: "text", error: true, text: "Type a command after the !, like !tailscale status." }); return; }
    setResult(null);
    setText("");
    setPastes([]);
    setOpenPaste(null);
    try {
      const r: { timedOut?: boolean } = await api("POST", `sessions/${sessionId}/shell`, { command });
      if (r.timedOut) setResult({ kind: "text", error: true, text: `!${command} was still running after ${SHELL_LIMIT_S} seconds, so Switchyard stopped it.` });
    } catch (e: any) {
      setText((cur) => (cur.trim() ? `${sent.text}\n\n${cur}` : sent.text));
      setPastes((cur) => [...sent.pastes, ...cur]);
      setResult({ kind: "text", error: true, text: e.message.replace(/^Request \S+ failed with message: /, "") });
    }
  };
  const choose = (s: Suggestion, run: boolean) => {
    if (run && s.command && !s.command.hint) return runCommand(s.command.name, "");
    setText(s.fill);
    setPick(0);
    requestAnimationFrame(() => box.current?.setSelectionRange(s.fill.length, s.fill.length));
  };
  // The text stays until the broker has accepted it, so a failed send (say, mid-restart) loses nothing.
  const submit = async (delivery: "next" | "after") => {
    if ((!text.trim() && !pictures.length && !pastes.length) || sending) return;
    const full = expand(text, pastes);
    // "!" runs the rest on this Mac, the way the CLI's shell mode does, so it works without the model.
    const bang = !pictures.length && full.match(/^!([\s\S]*)$/);
    if (bang) return runShell(bang[1].trim(), { text, pastes });
    const typed = slash && full.match(/^\/(\S*)(?:\s([\s\S]*))?$/);
    // A slash command runs as one, but only if it names a real command: "/Users/…" is a message.
    if (typed && !pictures.length) {
      const cmd = findCommand(commands ?? (await loadCommands(source!).catch(() => [])), typed[1]);
      if (cmd) return runCommand(cmd.name, (typed[2] ?? "").trim());
      // A borrowed list can miss this effort's own skills, so the new session gets the final say.
      if (!sessionId && /^[\w.:-]+$/.test(typed[1])) return runCommand(typed[1], (typed[2] ?? "").trim());
    }
    if (asking && picturesFit) {
      if (freeform) return reply(full, true, true, true);
      setResult({ kind: "text", error: true, text: "This question only takes one of its choices. Pick one above, or Ask me later." });
      return;
    }
    setResult(null);
    // The box clears at once and the thread shows the message straight away; a failed send puts
    // the text back, ahead of anything typed since.
    const sent = { text, pictures, pastes };
    setText("");
    setPictures([]);
    setPastes([]);
    setOpenPaste(null);
    setSending(true);
    const ok = await onSend({ prompt: full, images: sent.pictures.map(({ name, mimeType, data }) => ({ name, mimeType, data })), delivery, agentMode, choice: next });
    setSending(false);
    if (!ok) {
      setText((cur) => (cur.trim() ? `${sent.text}\n\n${cur}` : sent.text));
      setPictures((cur) => [...sent.pictures, ...cur]);
      setPastes((cur) => [...sent.pastes, ...cur]);
    }
  };
  return html`
    <div class="composer" onDragOver=${(e: DragEvent) => e.preventDefault()} onDrop=${(e: DragEvent) => {
        e.preventDefault();
        const dt = e.dataTransfer;
        if (!dt) return;
        const folders = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((x) => x?.isDirectory).map((x) => x!.name);
        add(dt.files, false, folders);
      }}>
      ${asking && html`
        <div class="answer-dock" ref=${dock} tabIndex="-1" role="group" aria-label=${`Question: ${asking.question}`} onKeyDown=${dockKeys}>
          <${Question} text=${asking.question} />
          ${questionNote}
          ${asking.fallback && html`<div class="fallback-note">${fallbackLine(asking.fallback)}</div>`}
          ${askChoices.length > 0 && html`<div class=${`choices${locked ? " locked" : ""}`}>${askChoices.map((c, i) => {
            const { recommended } = choiceLabel(c);
            return html`<button class=${recommended ? "recommended" : ""} disabled=${sending || locked} onClick=${() => reply(c, false, false)}>
              ${i < 9 && !TOUCH && html`<kbd aria-hidden="true">${i + 1}</kbd>`}<span class="choice-label">${askLabels[i]}</span>${recommended && html`<span class="rec-tag">Recommended</span>`}
            </button>`;
          })}</div>`}
          <div class="small-text muted">
            ${!picturesFit ? `This question ${offer ? "can't take these pictures" : "can't take pictures"}, so Send sends them as a message once it's answered. `
              : locked ? "Answer sends what you wrote. Clear it to pick a choice. · "
              : askChoices.length > 0 && !TOUCH ? `${askChoices.length > 1 ? `1–${Math.min(askChoices.length, 9)} pick` : "1 picks"} a choice · ` : ""}
            <button type="button" class="link" aria-keyshortcuts="Escape" title="Tell the agent to carry on and ask again later" onClick=${later}>Ask me later</button>${TOUCH ? "" : " (Esc)"}
          </div>
        </div>`}
      ${pictures.length > 0 && html`
        <div class="pictures">
          ${pictures.map((p) => html`<div class="picture" title=${p.name}><img src=${p.url} alt=${p.name} /><button class="ghost small" aria-label=${`Remove ${p.name}`} title="Remove" onClick=${() => remove(p)}>×</button></div>`)}
        </div>`}
      ${pastes.length > 0 && html`
        <div class="pastes">
          ${pastes.map((p) => html`
            <div class=${`paste${openPaste === p.n ? " open" : ""}`}>
              <button class="ghost paste-peek" aria-expanded=${openPaste === p.n} title=${openPaste === p.n ? "Hide" : "Show all of it"}
                  onClick=${() => setOpenPaste(openPaste === p.n ? null : p.n)}>
                <span class="paste-name">#${p.n}</span><code>${preview(p.text)}</code><span class="muted">${lineCount(p.text) > 1 ? `${lineCount(p.text)} lines` : `${p.text.length} chars`}</span>
              </button>
              <button class="ghost small" aria-label=${`Put paste #${p.n} back in the message as text`} title="Put it back in the message as text, to edit it" onClick=${() => unfoldPaste(p)}>↩</button>
              <button class="ghost small" aria-label=${`Remove paste #${p.n}`} title="Remove" onClick=${() => dropPaste(p)}>×</button>
            </div>`)}
          ${pastes.filter((p) => p.n === openPaste).map((p) => html`<pre class="paste-full" tabindex="0" aria-label=${`Paste #${p.n}`}>${p.text}</pre>`)}
        </div>`}
      ${result && html`
        <div ref=${resultBox} class=${`command-result${result.kind === "text" && result.error ? " bad" : ""}`} role="status"
            onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setResult(null); box.current?.focus(); } }}>
          <button class="ghost small dismiss" aria-label="Dismiss" title="Dismiss (Esc)" onClick=${() => setResult(null)}>×</button>
          ${result.kind === "choose"
            ? html`<b>${result.title}</b>
              <ul class="command-options">${result.options.map((o) => html`
                <li><button class="ghost" onClick=${() => { const fill = `/${result.command} ${o.name} `; setResult(null); setText(fill); box.current?.focus(); }}><code>${o.name}</code><span class="muted slash-desc">${o.description}</span></button></li>`)}
              </ul>`
            : result.markdown ? html`<div class="md" dangerouslySetInnerHTML=${md(result.text)}></div>` : html`<pre>${result.text}</pre>`}
        </div>`}
      ${sessionId && /^!/.test(text) && html`
        <div class="slash-menu"><div class="slash-usage"><code>!</code><span class="muted slash-desc">Runs the rest as a shell command on this Mac, in the session's folder, without the model. Stops after ${SHELL_LIMIT_S} seconds.</span></div></div>`}
      ${(suggestions.length > 0 || usage) && html`
        <div class="slash-menu">
          ${usage && html`<div class="slash-usage"><code>/${usage.name}</code>${usage.hint && html`<span class="slash-hint">${usage.hint}</span>`}<span class="muted slash-desc">${usage.description}</span>${busy && !usage.duringRun && html`<span class="slash-note">Can't run while the agent is working</span>`}</div>`}
          ${suggestions.length > 0 && html`
            <ul id=${listId} role="listbox" aria-label="Slash commands">
              ${suggestions.map((s, i) => html`
                <li id=${`${listId}-${i}`} role="option" aria-selected=${i === sel} class=${i === sel ? "on" : ""}
                    onMouseDown=${(e: MouseEvent) => e.preventDefault()} onClick=${() => choose(s, false)} onMouseMove=${() => i !== sel && setPick(i)}>
                  <code>${s.label}</code>${s.hint && html`<span class="slash-hint">${s.hint}</span>`}${s.tag && html`<span class="slash-tag">${s.tag}</span>`}<span class="muted slash-desc">${s.description}</span>
                </li>`)}
            </ul>`}
        </div>`}
      <textarea data-1p-ignore ref=${box} rows="3" aria-label=${answering ? "Your answer" : "Message"} aria-keyshortcuts=${shortcut("composer").aria} value=${text} placeholder=${asking ? (freeform ? (askChoices.length ? "Or write your own answer." : "Write your answer.") : "Pick one of the choices above.") : placeholder ?? (TOUCH ? (busy ? "Send steers the agent at its next step; Queue holds it for after this run." : "Write a message, or type / for commands.")
            : busy ? "↵ steers the agent at its next step; ⌃↵ queues it for after this run. Type / for commands. ⌘I jumps here." : "Write a message, or type / for commands. ⇧↵ adds a line; paste or drop images. ⌘I jumps here.")}
          role=${source ? "combobox" : undefined} aria-autocomplete=${source ? "list" : undefined} aria-expanded=${source ? suggestions.length > 0 : undefined}
          aria-controls=${suggestions.length ? listId : undefined} aria-activedescendant=${suggestions.length ? `${listId}-${sel}` : undefined}
          onInput=${(e: any) => { setText(e.target.value); setPick(0); }}
          onPaste=${(e: ClipboardEvent) => { const files = e.clipboardData?.files; if (files?.length) { e.preventDefault(); add(files, true); } else pasteText(e); }}
          onKeyDown=${(e: KeyboardEvent) => {
            if (suggestions.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((sel + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length); return; }
              if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); choose(suggestions[sel], false); return; }
              // Enter completes a partial name; once the name is whole, it runs the command.
              const whole = slash![2] === undefined && findCommand(commands!, slash![1]);
              if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !whole) { e.preventDefault(); choose(suggestions[sel], true); return; }
            }
            if (e.key === "Escape" && (suggestions.length || usage)) { e.preventDefault(); setDismissed(text); return; }
            if (e.key === "Escape" && result) { e.preventDefault(); setResult(null); return; }
            if (e.key === "Escape" && asking && !busy) { e.preventDefault(); later(); return; }
            // ⌃C interrupts at once, as in the CLI. On a Mac it isn't copy, so nothing is lost.
            if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "c" && busy && onStop) { e.preventDefault(); setArmed(false); onStop(); return; }
            if (e.key === "Escape" && busy && onStop) { e.preventDefault(); if (armed) { setArmed(false); onStop(); } else setArmed(true); return; }
            if (armed) setArmed(false);
            if (e.key === "Enter" && !e.shiftKey && !TOUCH) { e.preventDefault(); submit(busy && (e.ctrlKey || e.altKey) ? "after" : "next"); }
          }}></textarea>
      <div class="composer-opts">
        <${Select} aria-label="Mode" value=${agentMode} onChange=${(e: any) => { setAgentMode(e.target.value); localStorage.setItem("switchyard:agentMode", e.target.value); }}>
          <option value="autopilot">Autopilot</option>
          <option value="interactive">Interactive</option>
          <option value="plan">Plan</option>
        <//>
        <${ModelPicker} value=${shown} onChange=${change} />
        <button class="ghost attach" title="Attach images or files" aria-label="Attach images or files" onClick=${() => fileInput.current?.click()}>📎</button>
        <input ref=${fileInput} type="file" multiple hidden onChange=${(e: any) => { add(e.target.files); e.target.value = ""; }} />
        <div class="grow"></div>
        ${busy && onStop && html`
          <button class=${`stop${armed ? " armed" : ""}`} onClick=${onStop} title="Stop the agent (⌘., Esc twice, or ⌃C)" aria-keyshortcuts="Meta+Period Escape Escape Control+C" aria-live="polite">
            ${armed ? html`Esc again to stop` : html`Stop <kbd>esc</kbd>`}
          </button>`}
        ${busy && html`<button disabled=${sending} onClick=${() => submit("after")} title="Hold this until the current run has finished (⌃↵ or ⌥↵)" aria-keyshortcuts="Control+Enter Alt+Enter">Queue <kbd>⌃↵</kbd></button>`}
        <button class="primary" disabled=${sending} onClick=${() => submit("next")} title=${answering ? "Answer the question with what you wrote" : busy ? "Reaches the agent at its next step, without stopping it" : "Send"} aria-keyshortcuts="Enter">${answering ? "Answer" : "Send"} <kbd>↵</kbd></button>
      </div>
    </div>`;
}

// A link opened outside a Switchyard window goes to the window it belongs to, and this page says so.
function Handoff() {
  const [state, setState] = useState<{ window?: string; error?: string }>({});
  useEffect(() => { api("POST", "open-link", LINK).then((r: { window: string }) => setState({ window: r.window }), (e) => setState({ error: e.message })); }, []);
  const here = `${location.pathname}?window=main`;
  return html`
    <div class="handoff">
      <${Logo} />
      ${state.error ? html`<p role="alert">${state.error}</p>`
        : state.window ? html`<p role="status">Opened in Switchyard's “${state.window}” window. You can close this tab.</p>`
        : html`<p role="status">Opening in Switchyard…</p>`}
      <a href=${here} onClick=${(e: MouseEvent) => { e.preventDefault(); location.href = here; }}>Show it in this tab instead</a>
    </div>`;
}

render(LINK && !AWAY && !new URLSearchParams(location.search).has("window") ? html`<${Handoff} />` : html`<${App} />`, document.getElementById("app")!);
