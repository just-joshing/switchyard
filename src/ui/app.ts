// Switchyard's app: the list of conversations, a conversation, and the screens around them.
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { liveEvents } from "./live.ts";
import { choiceLabel, unmarked } from "./ask.ts";
import { GROUPS, rows, shownIn, topOf, type Ask, type Report, type Row, type Session } from "./list.ts";
import { call } from "./api.ts";
import { AddOnScreen, Spots, shownAddOn, type AddOn } from "./addons.ts";
import type { Effort } from "./chat.ts";
import { dispatch, go, ROUTE_EVENT, TOUCH } from "./common.ts";
import { Conversation } from "./conversation.ts";
import { TopicChip, WindowBar } from "./topic.ts";
import { eventsPath, HANDOFF, typed, typedHere, useWindowPresence, WINDOW } from "./windows.ts";
import { topicSlug, windowTopic } from "./links.ts";
import { Finder, openFinder } from "./finder.ts";
import { Automations } from "./automations.ts";
import { Settings } from "./settings.ts";
import { SecretCards } from "./secrets.ts";
import { take, useBroker } from "./state.ts";
import { useAttach } from "./attach.ts";
import { startChoice } from "./models.ts";
import { FileViewer } from "./files.ts";
import { Status, useUpdate } from "./foot.ts";
import { Dialogs } from "./dialog.ts";
import { sendingWhile } from "./keep.ts";

const DRAFT_KEY = "switchyard:next:draft";
const DONE_KEY = "switchyard:next:done-open";

/**
 * Which screen the address shows: a conversation (or one of its sub-agents, or one of its canvases
 * beside it), the got-better report, Automations, Settings, or an add-on.
 */
interface Route { id?: string; agentId?: string; agentName?: string; canvas?: string; better?: boolean; screen?: "automations" | "settings"; addon?: string }
const SCREENS = ["automations", "settings"] as const;
const route = (): Route => {
  // Session ids are letters, digits and dashes, so nothing else is taken for one.
  const id = /^\/s\/([\w-]+)$/.exec(location.pathname)?.[1];
  const q = new URLSearchParams(location.search);
  if (id) return { id, agentId: q.get("agent") ?? undefined, agentName: q.get("name") ?? undefined, canvas: q.get("canvas") ?? undefined };
  const screen = SCREENS.find((s) => location.pathname === `/${s}`);
  return { better: location.pathname === "/better", screen, addon: shownAddOn(location.pathname) };
};

// Links to the app's screens change the screen without reloading the page. ⌘, Ctrl and Shift still open a new tab or window.
document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!a || e.defaultPrevented || a.target || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  const to = new URL(a.href);
  if (to.origin !== location.origin || !/^\/((s|a)\/[^/]+|better|automations|settings)?$/.test(to.pathname)) return;
  e.preventDefault();
  go(to.pathname + to.search);
});

function useNow(everyMs: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t); }, []);
  return now;
}

function App() {
  const [sessions, setSessions] = useState<Record<string, Session> | undefined>(undefined);
  const [reports, setReports] = useState<Report[]>([]);
  const [addons, setAddons] = useState<AddOn[]>([]);
  const [efforts, setEfforts] = useState<Effort[]>([]);
  const [connected, setConnected] = useState(true);
  const [connection, setConnection] = useState(0);
  const [at, setAt] = useState(route);
  const [open, setOpen] = useState<string[]>([]);
  const here = useRef({ shown: at.id });
  here.current = { shown: at.id };
  useWindowPresence();
  useEffect(() => {
    const moved = () => setAt(route());
    addEventListener("popstate", moved);
    addEventListener(ROUTE_EVENT, moved);
    return () => { removeEventListener("popstate", moved); removeEventListener(ROUTE_EVENT, moved); };
  }, []);
  const topics = useMemo(() => topicsOf(Object.values(sessions ?? {})), [sessions]);
  const mine = WINDOW && windowTopic(WINDOW);
  const named = mine && (topics.find((t) => topicSlug(t) === mine) ?? mine);
  useEffect(() => { if (!at.id && at.addon === undefined) document.title = named ? `${named} · Switchyard` : "Switchyard"; }, [at.id, at.addon, at.better, named]);
  const now = useNow(60_000);
  // Here rather than in the footer, so a window showing an add-on updates too.
  useUpdate(useBroker().newerUi);

  useEffect(() => liveEvents(eventsPath, {
    open: () => setConnected(true),
    close: () => setConnected(false),
    message: (m) => {
      take(m);
      if (m.type === "snapshot") {
        setSessions(Object.fromEntries(m.sessions.map((s: Session) => [s.id, s])));
        setReports(m.improvements ?? []);
        setAddons(m.addons ?? []);
        setEfforts(m.efforts ?? []);
        setOpen(m.openWindows ?? []);
        setConnection((n) => n + 1);
      }
      if (m.type === "windows-open") setOpen(m.open);
      // A link opened outside Switchyard, for a conversation this window shows.
      if (m.type === "show" && WINDOW && m.window === WINDOW) {
        go(`/s/${encodeURIComponent(m.sessionId)}`);
        window.focus();
      }
      // A conversation typed here that handed its message to another: the other one stays here instead.
      if (m.type === "handover") {
        if (typed().has(m.from)) typedHere(m.to);
        if (here.current.shown === m.from) go(`/s/${encodeURIComponent(m.to)}`);
      }
      if (m.type === "improvements") setReports(m.reports);
      if (m.type === "addons") setAddons(m.addons);
      if (m.type === "session" && m.session) setSessions((prev) => ({ ...prev, [m.session.id]: m.session }));
      if (m.type === "effort") setEfforts((prev) => [...prev.filter((e) => e.id !== m.effort.id), m.effort]);
      if (m.type === "items" || m.type === "pending" || m.type === "reset") dispatch(m.sessionId, m);
      if (m.type === "decisions") dispatch(`decisions:${m.effortId}`, m);
    },
  }), []);

  // A worker's screen marks the conversation it works for in the list.
  const shown = at.id ? (sessions && topOf(Object.values(sessions)).get(at.id)) ?? at.id : undefined;
  const list = useMemo(() => {
    if (!sessions) return [];
    const all = rows(Object.values(sessions), now, reports);
    const mine = typed();
    const stay = new Set([...(shown ? [shown] : []), ...all.filter((r) => r.group !== "done" && (mine.has(r.id) || (WINDOW && sessions[r.id]?.startedIn === WINDOW))).map((r) => r.id)]);
    return shownIn(all, WINDOW, open, stay);
  }, [sessions, now, reports, open, shown]);
  const everyone = useMemo(() => Object.values(sessions ?? {}), [sessions]);
  const extras = html`<${Finder} sessions=${everyone} /><${SecretCards} /><${FileViewer} /><${Dialogs} />`;
  if (at.addon !== undefined) return html`<${AddOnScreen} addon=${addons.find((a) => a.id === at.addon)} loading=${!sessions} />${extras}`;
  const foot = (screen: string, label: string) => html`<a href=${`/${screen}`} aria-current=${at.screen === screen ? "page" : undefined}>${label}</a>`;
  return html`
    <div class=${`app${at.id || at.better || at.screen ? " detail" : ""}`}>
      <aside class="side" aria-label="Conversations">
        <${NewBox} onStarted=${typedHere} />
        <${WindowBar} open=${open} topics=${topics} />
        <${Spots} addons=${addons} />
        ${!connected && html`<div class="offline" role="status">Reconnecting to Switchyard…</div>`}
        <${List} rows=${list} loading=${!sessions} shown=${shown} better=${at.better} chips=${{ topics, open }} />
        <nav class="foot" aria-label="More">
          <button type="button" class="link" aria-keyshortcuts="Meta+K" onClick=${openFinder}>Search${!TOUCH && html` <kbd aria-hidden="true">⌘K</kbd>`}</button>
          ${foot("automations", "Automations")}
          ${foot("settings", "Settings")}
          <span class="here"><${Status} sessions=${everyone} connection=${connection} /></span>
        </nav>
      </aside>
      ${at.id ? html`<${Conversation} key=${at.id} id=${at.id} agentId=${at.agentId} agentName=${at.agentName} canvas=${at.canvas} sessions=${sessions ?? {}} efforts=${efforts} connection=${connection} now=${now} />`
        : at.better ? html`<${Better} reports=${reports} loading=${!sessions} />`
        : at.screen === "automations" ? html`<${Automations} sessions=${sessions ?? {}} loading=${!sessions} />`
        : at.screen === "settings" ? html`<${Settings} />`
        : html`<main class="blank"><p>Pick a conversation, or say what you want done.</p></main>`}
      ${extras}
    </div>`;
}

/** Every topic on an open conversation, most recently active first. */
const topicsOf = (sessions: Session[]) => [...new Set(sessions.filter((s) => !s.closedAt && s.topic).sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt)).map((s) => s.topic!))];

function NewBox({ onStarted }: { onStarted: (id: string) => void }) {
  const [text, setText] = useState(sessionStorage.getItem(DRAFT_KEY) ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const attach = useAttach(`${DRAFT_KEY}:pictures`, box, (u) => change(u), setError);

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "n") { e.preventDefault(); box.current?.focus(); }
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, []);
  const change = (update: (cur: string) => string) => setText((cur) => {
    const value = update(cur);
    if (value) sessionStorage.setItem(DRAFT_KEY, value);
    else sessionStorage.removeItem(DRAFT_KEY);
    return value;
  });
  const edit = (value: string) => change(() => value);
  // Starts a session the way today's New session does: in Scratch, from where it files itself.
  const send = async () => {
    const prompt = text.trim();
    if (!prompt || sending) return;
    setSending(true);
    setError("");
    try {
      const { id } = await call("POST", "efforts/scratch/sessions", { prompt, images: attach.pictures, ...(await startChoice()), agentMode: localStorage.getItem("switchyard:agentMode") ?? "autopilot", ...(WINDOW ? { window: WINDOW } : {}) });
      if (id) onStarted(id);
      edit("");
      attach.setPictures(() => []);
    } catch (e: any) {
      setError(`Couldn't start it: ${e.message}`);
    } finally {
      setSending(false);
    }
  };

  return html`
    <form class=${text.includes("\n") ? "new lines" : "new"} onSubmit=${(e: Event) => { e.preventDefault(); send(); }} onDragOver=${(e: DragEvent) => e.preventDefault()} onDrop=${attach.onDrop}>
      <label class="hidden" for="new-box">What do you want done?</label>
      <textarea id="new-box" ref=${box} rows="1" placeholder="What do you want done?" aria-keyshortcuts="Meta+N" value=${text} readOnly=${sending}
        onInput=${(e: any) => edit(e.target.value)} onPaste=${attach.onPaste}
        onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !TOUCH) { e.preventDefault(); send(); } }} />
      <span class="tools">
        ${attach.button}
        ${!TOUCH && !text && html`<kbd aria-hidden="true">⌘N</kbd>`}
        ${(TOUCH || text) && html`<button class="primary small" disabled=${sending || !text.trim()}>${sending ? "Starting…" : "Start"}</button>`}
      </span>
      ${error && html`<div class="error" role="alert">${error}</div>`}
      ${attach.shown}
    </form>`;
}

type Chips = { topics: string[]; open: string[] };

function List({ rows, loading, shown, better, chips }: { rows: Row[]; loading: boolean; shown?: string; better?: boolean; chips: Chips }) {
  const [doneOpen, setDoneOpen] = useState(localStorage.getItem(DONE_KEY) === "1");
  if (loading) return html`<div class="list"><p class="note" role="status">Loading…</p></div>`;
  if (!rows.length) return html`<div class="list"><p class="note">Nothing yet. Say what you want done above.</p></div>`;

  const section = (label: string, rs: Row[]) => html`
    <section aria-label=${label}>
      <h2>${label} <span class="count">${rs.length}</span></h2>
      <ul>${rs.map((r) => html`<${RowItem} key=${r.id} row=${r} current=${r.href ? better : r.id === shown} chips=${chips} />`)}</ul>
    </section>`;
  const done = rows.filter((r) => r.group === "done");
  return html`
    <div class="list">
      ${GROUPS.filter((g) => g.id !== "done").map((g) => {
        const rs = rows.filter((r) => r.group === g.id);
        return rs.length ? section(g.label, rs) : null;
      })}
      ${done.length > 0 && html`
        <details class="done" open=${doneOpen} onToggle=${(e: any) => { setDoneOpen(e.target.open); localStorage.setItem(DONE_KEY, e.target.open ? "1" : "0"); }}>
          <summary>${done.length} done</summary>
          <ul>${done.map((r) => html`<${RowItem} key=${r.id} row=${r} current=${r.href ? better : r.id === shown} chips=${chips} />`)}</ul>
        </details>`}
    </div>`;
}

const SIGNAL: Record<Row["group"], [string, string]> = { needs: ["?", "Needs you"], finished: ["✓", "Finished"], working: ["", "Working"], kept: ["★", "Kept"], done: ["•", "Done"] };

function RowItem({ row, current, chips }: { row: Row; current: boolean; chips: Chips }) {
  const ask = row.asks[0];
  const target = ask?.sessionId ?? row.id;
  const [mark, label] = row.failed && !ask ? ["!", "Failed"] : row.waiting ? ["", "Waiting"] : SIGNAL[row.group];
  return html`
    <li class=${`row ${row.group}${row.failed ? " failed" : ""}${row.unread ? " unread" : ""}${row.offerClose ? " offer" : ""}${row.waiting ? " waiting" : ""}`}>
      <a href=${row.href ?? `/s/${encodeURIComponent(target)}`} aria-current=${current ? "page" : undefined}>
        <span class=${`sig${row.mark ? " own" : ""}`} role="img" aria-label=${label}>${row.mark ?? mark}</span>
        <span class="text">
          <span class="title">${ask ? ask.text || "A question" : row.title}</span>
          <span class="line">${ask ? [row.title, row.asks.length > 1 ? `${row.asks.length - 1} more` : ""].filter(Boolean).join(" · ") : row.line}</span>
        </span>
        ${row.unread && html`<span class="dot" role="img" aria-label="Unread"></span>`}
      </a>
      ${row.topic && html`<${TopicChip} id=${row.id} title=${row.title} topic=${row.topic} topics=${chips.topics} open=${chips.open} />`}
      ${ask && html`<${Answer} key=${ask.requestId} ask=${ask} />`}
      ${(row.offerClose || row.group === "kept") && html`<${Settle} id=${row.id} kept=${row.group === "kept"} />`}
    </li>`;
}

// Once nothing a conversation made is left and it's been read, its status line offers to close it or
// keep it. Left alone, it folds into Done. A kept one offers to close it or stop keeping it.
function Settle({ id, kept }: { id: string; kept?: boolean }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const act = async (path: string, body?: unknown) => {
    setSending(true);
    setError("");
    try {
      await call("POST", `conversations/${encodeURIComponent(id)}/${path}`, body);
    } catch (e: any) {
      setError(`Didn't work: ${e.message}`);
    } finally {
      setSending(false);
    }
  };
  return html`
    <span class="settle" role="group" aria-label=${kept ? "Done keeping it?" : "Finished with it?"}>
      ${error && html`<span class="error" role="alert">${error}</span>`}
      <button type="button" disabled=${sending} title="Close it and its helpers" onClick=${() => act("close")}>Close</button>
      <span aria-hidden="true">·</span>
      ${kept ? html`<button type="button" disabled=${sending} title="Stop keeping it, so it folds into Done" onClick=${() => act("keep", { kept: false })}>Unkeep</button>`
        : html`<button type="button" disabled=${sending} title="Keep it in the list" onClick=${() => act("keep", { kept: true })}>Keep</button>`}
    </span>`;
}

// Picks the question's answer from the row. Forms, plans, permission requests and questions
// without choices open the conversation instead.
function Answer({ ask }: { ask: Ask }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (ask.kind !== "ask" || !ask.choices?.length) return html`<div class="choices"><span class="hint">Open it to answer</span></div>`;
  const labels = unmarked(ask.choices.map((c) => choiceLabel(c).label));
  const pick = async (choice: string) => {
    setSending(true);
    setError("");
    try {
      await sendingWhile(call("POST", `sessions/${encodeURIComponent(ask.sessionId)}/answer`, { requestId: ask.requestId, response: { answer: choice, wasFreeform: false } }));
    } catch (e: any) {
      setError(`Didn't send: ${e.message}`);
      setSending(false);
    }
  };
  return html`
    <div class="choices" role="group" aria-label="Answer">
      ${ask.choices.map((c, i) => html`<button type="button" class=${`small${choiceLabel(c).recommended ? " rec" : ""}`} disabled=${sending} onClick=${() => pick(c)}>
        ${labels[i]}${choiceLabel(c).recommended && html`<span class="hidden"> (recommended)</span>`}</button>`)}
      ${error && html`<span class="error" role="alert">${error}</span>`}
    </div>`;
}

// What runs changed on their own, newest first, with why and an Undo for each. Seeing it marks them
// read, so a tab left open overnight doesn't mark the morning's report read unseen.
function Better({ reports, loading }: { reports: Report[]; loading: boolean }) {
  useEffect(() => {
    const read = () => {
      if (document.visibilityState !== "visible") return;
      for (const r of reports) if (!r.readAt) call("POST", `improvements/${encodeURIComponent(r.id)}/read`).catch(() => {});
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [reports]);
  const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return html`
    <main class="better" aria-labelledby="better-title">
      <a class="back" href="/">← Conversations</a>
      <h1 id="better-title">✦ Switchyard got better</h1>
      <p class="note">Changes made without being asked, and why. Undo starts a session that reverts one.</p>
      ${loading ? html`<p class="note" role="status">Loading…</p>` : !reports.length && html`<p class="note">Nothing has changed on its own yet.</p>`}
      ${reports.map((r) => html`
        <section key=${r.id} aria-label=${r.run ?? "A run"}>
          <h2>${r.run ?? "A run"} · ${when(r.at)}</h2>
          <ul>${r.items.map((item, i) => html`<${Change} key=${i} report=${r.id} index=${i} item=${item} />`)}</ul>
        </section>`)}
    </main>`;
}

function Change({ report, index, item }: { report: string; index: number; item: Report["items"][number] }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const undo = async () => {
    setSending(true);
    setError("");
    try {
      await call("POST", `improvements/${encodeURIComponent(report)}/undo`, { item: index });
    } catch (e: any) {
      setError(`Couldn't start it: ${e.message}`);
    } finally {
      setSending(false);
    }
  };
  return html`
    <li class="change">
      <strong>${item.what}</strong>
      <p class="why">${item.why}</p>
      <div class="acts">
        ${item.links.map((l) => html`<a href=${l.url} target="_blank" rel="noopener">${l.label}</a>`)}
        ${item.undoSession
          ? html`<a href=${`/s/${encodeURIComponent(item.undoSession)}`}>Undo started · open it</a>`
          : item.undo && html`<button type="button" class="small" disabled=${sending} onClick=${undo}>${sending ? "Starting…" : "Undo"}</button>`}
        ${error && html`<span class="error" role="alert">${error}</span>`}
      </div>
    </li>`;
}

/** A conversation's link opened in a browser tab: the broker shows it in the Switchyard window it belongs to. */
function Handoff({ id }: { id: string }) {
  const [state, setState] = useState<{ window?: string; error?: string }>({});
  useEffect(() => { call("POST", "open-link", { sessionId: id }).then((r) => setState({ window: r.window }), (e) => setState({ error: e.message })); }, []);
  const here = `${location.pathname}?window=all`;
  return html`
    <main class="blank handoff">
      ${state.error ? html`<p role="alert">${state.error}</p>`
        : state.window ? html`<p role="status">Opened in Switchyard's “${state.window}” window. You can close this tab.</p>`
        : html`<p role="status">Opening in Switchyard…</p>`}
      <p><a href=${here} onClick=${(e: MouseEvent) => { e.preventDefault(); location.href = here; }}>Show it in this tab instead</a></p>
    </main>`;
}

render(HANDOFF ? html`<${Handoff} id=${route().id!} />` : html`<${App} />`, document.getElementById("app")!);
