// The conversation screen: the chat in the middle, live, with its message box; the goal and what
// it made beside it; and any canvas it opened beside or over the chat.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { sendingWhile } from "./keep.ts";
import { html } from "htm/preact";
import { mergeItems } from "./thread.ts";
import { activityLine, entries, helperLine, helpers, routedLines, type Effort, type Item } from "./chat.ts";
import { describe, topOf, under, type Session } from "./list.ts";
import { Panel } from "./panel.ts";
import { Checks } from "./checks.ts";
import { linkFiles } from "./files.ts";
import { CanvasMenu, CanvasPane, useCanvases } from "./canvas.ts";
import { Composer, Question, type Back, type Pending } from "./compose.ts";
import { call, dispatch, go, md, ROUTE_EVENT, useEvents, usePopup } from "./common.ts";

interface Detail { items: Item[]; pending: Pending[]; error?: string }

/**
 * A thread fetched whole, then kept live from the event stream. Events that land while it's being
 * fetched are held and replayed over the result, so a fetch that started before them can't undo them.
 * Each new connection fetches again, since events sent while the page was cut off are gone. The
 * thread on screen stays up meanwhile, so a question being answered isn't redrawn empty.
 */
function useThread(key: string, path: string, connection: number): Detail | undefined {
  const [detail, setDetail] = useState<Detail | undefined>(undefined);
  const held = useRef<any[] | undefined>(undefined);
  const step = (d: Detail, m: any): Detail => (m.type === "items" ? { ...d, items: mergeItems(d.items, m.items) } : m.type === "pending" ? { ...d, pending: m.pending } : d);
  const load = useRef(() => {});
  const shown = useRef(path);
  useEffect(() => {
    if (!connection) return;
    let live = true;
    load.current = () => {
      const mine: any[] = [];
      held.current = mine;
      call("GET", path).then(
        (d: Detail) => { if (live && held.current === mine) { held.current = undefined; setDetail(mine.reduce(step, { items: d.items, pending: d.pending ?? [] })); } },
        (e) => { if (live && held.current === mine) { held.current = undefined; setDetail({ items: [], pending: [], error: e.message }); } });
    };
    if (shown.current !== path) { shown.current = path; setDetail(undefined); }
    load.current();
    return () => { live = false; };
  }, [path, connection]);
  useEvents(key, (m) => {
    if (m.type === "reset") return load.current();
    if (held.current) held.current.push(m);
    else setDetail((d) => d && step(d, m));
  });
  return detail;
}

export function Conversation({ id, agentId, agentName, canvas, sessions, efforts, connection, now }: { id: string; agentId?: string; agentName?: string; canvas?: string; sessions: Record<string, Session>; efforts: Effort[]; connection: number; now: number }) {
  const session = sessions[id];
  const all = Object.values(sessions);
  const detail = useThread(agentId ? `${id}/${agentId}` : id, agentId ? `sessions/${id}/agent?agentId=${encodeURIComponent(agentId)}` : `sessions/${id}/items`, connection);
  const effort = efforts.find((e) => e.id === session?.effortId);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelWrap = usePopup(panelOpen, () => setPanelOpen(false));
  const [error, setError] = useState("");
  const run = (p: Promise<unknown>) => p.then(() => true, (e) => { setError(e.message); return false; });

  useEffect(() => { if (session) document.title = agentId ? `${agentName ?? "Sub-agent"} · ${session.title}` : session.title; }, [session?.title, agentId]);
  useEffect(() => {
    if (!session || agentId) return;
    const mark = () => { if (!document.hidden) call("POST", `sessions/${id}/seen`).catch(() => {}); };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [id, agentId, !!session, session?.unread]);

  const canvases = useCanvases(session, detail !== undefined, run);
  // Opened from search for one of its canvases, that canvas comes up beside the chat.
  const asked = canvas && canvases.list.some((c) => c.instanceId === canvas);
  // The address then drops it, so picking the same one again after hiding it shows it again.
  useEffect(() => {
    if (!asked) return;
    canvases.show(canvas);
    const to = new URL(location.href);
    to.searchParams.delete("canvas");
    history.replaceState(null, "", to.pathname + to.search);
    dispatchEvent(new Event(ROUTE_EVENT));
  }, [id, canvas, asked]);
  if (!session) return html`<main class="conv-empty"><p>${Object.keys(sessions).length ? "That conversation isn't open any more." : "Loading…"} <a href="/">Back to the list</a></p></main>`;

  const tops = topOf(all);
  const up = tops.get(id) !== id ? sessions[tops.get(id)!] : undefined;
  const busy = session.status === "running" || session.status === "starting";
  const line = agentId ? "read-only" : session.questions?.length ? "needs you" : describe(session, under(id, all), now)?.line ?? session.conversation?.line ?? "";
  const panel = html`<${Panel} session=${session} effort=${effort} onCanvas=${canvases.show} />`;

  return html`
    <main class=${`conv${canvases.shown ? " with-canvas" : ""}`} aria-label=${session.title}>
      <header class="conv-head">
        <a class=${`back${agentId || up ? "" : " home"}`} href=${agentId ? `/s/${encodeURIComponent(id)}` : up ? `/s/${encodeURIComponent(up.id)}` : "/"}
          aria-label=${agentId ? `Back to ${session.title}` : up ? `Back to ${up.title}` : "All conversations"}>←<span class="wide-only"> ${agentId ? session.title : up ? up.title : ""}</span></a>
        <h1>${agentId ? agentName ?? "Sub-agent" : session.title}</h1>
        ${session.topic && html`<span class="topic" title="Its topic">${session.topic}</span>`}
        <span class="line">${line}</span>
        ${!agentId && html`<${CanvasMenu} canvases=${canvases} />`}
        ${!agentId && html`<div class="fold details" ref=${panelWrap}>
          <button type="button" class="ghost small" aria-expanded=${panelOpen} onClick=${() => setPanelOpen(!panelOpen)}>Details ▾</button>
          ${panelOpen && html`<div class="popup sheet" role="dialog" aria-label="Goal and what was made">${panel}</div>`}
        </div>`}
      </header>
      <div class="banners">
      ${!agentId && html`<${Checks} session=${session} run=${run} />`}
      ${!agentId && routedLines(session, sessions).map((r) => html`
        <p class="routed banner" key=${r.from} role="status">${`${r.text} · `}<button type="button" class="link" aria-label=${r.label} title=${r.label}
            onClick=${() => run(call("POST", `sessions/${encodeURIComponent(r.from)}/separate`)).then((ok) => ok && go(`/s/${encodeURIComponent(r.from)}`))}>${r.undo}</button></p>`)}
      ${error && html`<div class="error banner" role="alert">${error} <button type="button" class="ghost small" onClick=${() => setError("")}>Dismiss</button></div>`}
      </div>
      <div class="chat-col">
        <${Chat} detail=${detail} session=${session} agentId=${agentId} helpers=${agentId ? [] : helpers(id, all, detail?.items ?? [])} busy=${busy} run=${run} onCanvas=${canvases.show} />
        ${agentId ? html`<p class="readonly">Read-only: a sub-agent takes instructions only from the session that started it.</p>`
          : session.elsewhere ? html`<p class="readonly">Open in a terminal. Close it there to continue here.</p>`
          : html`<${Composer} key=${id} session=${session} busy=${busy} run=${run} />`}
      </div>
      ${canvases.shown && html`<${CanvasPane} canvas=${canvases.shown} onHide=${canvases.hide} />`}
      ${!agentId && html`<aside class="panel" aria-label="Goal and what was made">${panel}</aside>`}
    </main>`;
}

/** The chat column's scrolling part: follows new output while you're at the bottom, and stops when you scroll up. */
function Chat({ detail, session, agentId, helpers: hs, busy, run, onCanvas }: { detail?: Detail; session: Session; agentId?: string; helpers: ReturnType<typeof helpers>; busy: boolean; run: (p: Promise<unknown>) => Promise<boolean>; onCanvas: (id: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const following = useRef(true);
  useEffect(() => {
    const el = scroller.current!;
    const toEnd = () => { if (following.current) el.scrollTop = el.scrollHeight; };
    const scrolled = () => { following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; setAway(!following.current); };
    const watch = new ResizeObserver(toEnd);
    watch.observe(body.current!);
    watch.observe(el);
    el.addEventListener("scroll", scrolled, { passive: true });
    return () => { watch.disconnect(); el.removeEventListener("scroll", scrolled); };
  }, []);
  const toEnd = () => { following.current = true; setAway(false); scroller.current!.scrollTop = scroller.current!.scrollHeight; };

  const chat = useMemo(() => entries(detail?.items ?? []), [detail?.items]);
  useEffect(() => { if (body.current) linkFiles(body.current, session.id); }, [chat]);
  const last = detail?.items[detail.items.length - 1];
  const answer = (p: Pending, response: unknown) => { toEnd(); return run(sendingWhile(call("POST", `sessions/${session.id}/answer`, { requestId: p.requestId, response }))); };
  return html`
    <div class="chat" ref=${scroller} tabindex="0" aria-label="Messages">
      <div class="chat-body" ref=${body}>
        ${!detail && html`<p class="note" role="status">Loading…</p>`}
        ${detail?.error && html`<p class="error" role="alert">Couldn't load it: ${detail.error}</p>`}
        ${detail && !detail.error && !chat.length && html`<p class="note">Nothing yet.</p>`}
        ${chat.map((e) => (e.kind === "message" ? html`<${Message} key=${e.item.id} item=${e.item} sessionId=${session.id} />`
          : e.kind === "fresh" ? html`<p class="fresh-line" role="separator" key=${e.item.id}><span>${e.item.text}</span></p>`
          : html`<${Activity} key=${e.id} items=${e.items} sessionId=${session.id} onCanvas=${onCanvas} />`))}
        ${hs.length > 0 && html`<${Helpers} helpers=${hs} />`}
        ${!agentId && detail?.pending.map((p) => html`<${Question} key=${p.requestId} p=${p} sessionId=${session.id} onAnswer=${(r: unknown) => answer(p, r)} />`)}
        ${busy && !last?.streaming && html`<p class="working" role="status"><span class="dots" aria-hidden="true"></span>${session.status === "starting" ? "Starting…" : "Working…"}</p>`}
        ${session.resultWaiting && !busy && html`<p class="note" role="status">${session.resultWaiting} finished. Your next message hands the agent its result.</p>`}
        ${!agentId && (session.outbox ?? []).map((o, n) => html`
          <div class="msg me queued" key=${o.id ?? o.messageId ?? n}>
            <div dangerouslySetInnerHTML=${md(o.text, true)}></div>
            <div class="meta">${o.delivery === "next" ? "Reaches it at its next step" : "Queued until this run finishes"}
              ${(o.id || o.messageId) && html`<button type="button" class="ghost small" title="Take it back into the message box before the agent reads it"
                onClick=${() => run((o.id ? call("POST", `sessions/${session.id}/unqueue`, { queueId: o.id }) : call("POST", `sessions/${session.id}/withdraw`, { messageId: o.messageId }))
                  .then((r: Back) => dispatch(`draft:${session.id}`, { text: r.text ?? o.text, images: r.images ?? [] })))}>Take back</button>`}</div>
          </div>`)}
      </div>
      ${away && html`<button type="button" class="small jump" onClick=${toEnd}>↓ Latest</button>`}
    </div>`;
}

// A sub-agent's own transcript doesn't say its name, so the link carries it.
const agentLink = (sessionId: string, agentId: string, name?: string) =>
  `/s/${encodeURIComponent(sessionId)}?${new URLSearchParams({ agent: agentId, ...(name ? { name } : {}) })}`;

function Message({ item, sessionId }: { item: Item; sessionId: string }) {
  const time = new Date(item.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (item.kind === "user" || item.kind === "answer") return html`
    <div class="msg me">
      ${item.kind === "answer" && html`<div class="meta">Answered: ${item.detail ?? item.question}</div>`}
      ${item.scheduled ? html`<div class="meta">Scheduled prompt #${item.scheduled}</div>` : null}
      ${!!item.images && html`<div class="pictures">${Array.from({ length: item.images }, (_, n) => {
        const src = `/api/sessions/${encodeURIComponent(sessionId)}/image?item=${encodeURIComponent(item.id)}&n=${n}`;
        return html`<a href=${src} target="_blank" aria-label=${`Picture ${n + 1}, larger`}><img src=${src} alt=${`Picture ${n + 1}`} loading="lazy" /></a>`;
      })}</div>`}
      <div dangerouslySetInnerHTML=${md(item.text, true)}></div>
      <time class="meta" datetime=${item.ts}>${time}</time>
    </div>`;
  return html`
    <div class=${`msg them${item.streaming ? " streaming" : ""}`}>
      ${item.kind === "peer" && html`<div class="meta">From ${item.name ?? "another session"}</div>`}
      <div class="md" dangerouslySetInnerHTML=${md(item.text)}></div>
      ${!item.streaming && html`<time class="meta" datetime=${item.ts}>${time}</time>`}
    </div>`;
}

function Activity({ items, sessionId, onCanvas }: { items: Item[]; sessionId: string; onCanvas: (id: string) => void }) {
  const running = items.some((i) => i.status === "running");
  return html`
    <details class=${`act${items.some((i) => i.status === "error") ? " failed" : ""}${running ? " running" : ""}`}>
      <summary>${activityLine(items)}</summary>
      <ul>${items.map((i) => html`<li key=${i.id}>
        ${i.kind === "reasoning" ? html`<details><summary>Thought</summary><div class="md" dangerouslySetInnerHTML=${md(i.text)}></div></details>`
          : i.kind === "notice" ? html`${i.canvas ? html`<button type="button" class="link" onClick=${() => onCanvas(i.canvas!)}>${i.name ?? "Canvas"}</button> ` : null}${i.text}`
          : i.kind === "subagent" && i.agentId ? html`<a href=${agentLink(sessionId, i.agentId, i.name)}>${i.name}</a> <span class="muted">${i.detail ?? ""}</span>`
          : html`<details><summary><b>${i.kind === "shell" ? "$" : i.name}</b> ${i.detail} ${i.status === "error" ? html`<span class="bad">failed</span>` : i.exitCode ? html`<span class="bad">exit ${i.exitCode}</span>` : null}</summary>${i.text ? html`<pre>${i.text}</pre>` : html`<p class="muted">No output yet.</p>`}</details>`}
      </li>`)}</ul>
    </details>`;
}

function Helpers({ helpers: hs }: { helpers: ReturnType<typeof helpers> }) {
  return html`
    <details class=${`act helpers${hs.some((h) => h.working) ? " running" : ""}`}>
      <summary>${helperLine(hs)}</summary>
      <ul>${hs.map((h) => html`<li key=${h.key}>
        <a href=${h.agentId ? agentLink(h.sessionId, h.agentId, h.name) : `/s/${encodeURIComponent(h.sessionId)}`}>${h.name}</a>
        <span class=${h.failed ? "bad" : "muted"}> ${h.working ? "working" : h.failed ? "failed" : "done"}</span></li>`)}</ul>
    </details>`;
}

