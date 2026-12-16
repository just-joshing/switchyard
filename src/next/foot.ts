// The footer's status: one small button for the Mac's memory, a restart waiting on busy
// conversations, an update to load and what's new, and, when there are any, the notices from
// Switchyard's notices.d scripts (a failed backup, say) and the local servers sessions started.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { call, usePopup } from "./common.ts";
import { chip, restartLine, tight } from "./status.ts";
import { useBroker } from "./state.ts";
import { actBody, NoticeItems, type Notice } from "./notices.ts";
import type { Session } from "./list.ts";
import { wouldLose } from "../ui/keep.ts";

// The same key today's UI keeps, so a change read in either counts as read in both.
const SEEN_KEY = "switchyard:seen-version";
// An update loads itself once the window has been in the background this long.
const AWAY_MS = 3000;
interface Change { sha: string; subject: string; summary: string; date: string; images: string[] }
const gb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

/**
 * Reloads for an update once you've been in another window for a few seconds, unless that would
 * lose something (ui/keep.ts): message boxes keep their drafts per tab, but a picture too big to
 * keep, a message on its way or typing anywhere else wouldn't survive it.
 */
export function useUpdate(newer?: string) {
  useEffect(() => {
    if (!newer) return;
    let awaySince = 0;
    const t = setInterval(() => {
      if (!document.hidden && document.hasFocus()) { awaySince = 0; return; }
      awaySince ||= Date.now();
      if (Date.now() - awaySince < AWAY_MS || wouldLose()) return;
      // The broker restarts with some updates, and a reload that lands mid-restart shows Edge's error page.
      fetch("/next", { method: "HEAD", cache: "no-store" }).then((r) => { if (r.ok && !wouldLose()) location.reload(); }, () => {});
      awaySince = Date.now();
    }, 1000);
    return () => clearInterval(t);
  }, [newer]);
}

export function Status({ sessions, connection }: { sessions: Session[]; connection: number }) {
  const b = useBroker();
  const [open, setOpen] = useState(false);
  const wrap = usePopup(open, () => setOpen(false));
  const [news, setNews] = useState<{ head: string; changes: Change[] } | undefined>(undefined);
  const [reading, setReading] = useState<{ head: string; changes: Change[] } | undefined>(undefined);
  // Each new connection may be a broker restarted onto new code.
  useEffect(() => {
    if (!connection) return;
    const seen = localStorage.getItem(SEEN_KEY);
    call("GET", `changes${seen ? `?since=${seen}` : ""}`).then((r) => setNews(r.changes.length ? r : undefined), () => {});
  }, [connection, b.newerUi]);
  const read = (all: boolean) => {
    setOpen(false);
    if (news && !all) return setReading(news);
    call("GET", "changes").then(setReading, () => {});
  };
  const done = () => { if (reading) localStorage.setItem(SEEN_KEY, reading.head); setNews(undefined); setReading(undefined); };

  const r = b.resources;
  const asking = sessions.filter((s) => (s.pending ?? 0) > 0).length;
  const c = chip(r, b.restart, asking, !!b.newerUi);
  const restart = restartLine(b.restart, asking);
  const down = b.servers.filter((v) => !v.up).length;
  return html`
    <${Notices} notices=${b.notices} />
    <div class="fold status" ref=${wrap}>
      <button type="button" class=${`ghost small chip ${c.tone}`} aria-expanded=${open} aria-label=${`Status: ${c.said}${news ? `, ${news.changes.length} new in Switchyard` : ""}`} onClick=${() => setOpen(!open)}>
        ${r?.totalMB ? html`<span class="mini" aria-hidden="true"><span style=${`width:${Math.round((100 * r.usedMB) / r.totalMB)}%`}></span></span>` : null}
        ${c.label}${news && html` <span class="news" aria-hidden="true">✦${news.changes.length}</span>`}${down > 0 && html` <span class="bad" aria-hidden="true">●</span>`}
      </button>
      ${open && html`<div class="popup up status-pop" role="dialog" aria-label="Status">
        ${r?.totalMB && html`<div class=${`memory ${c.tone}`}>
          <div class="bar" aria-hidden="true"><span style=${`width:${Math.round((100 * r.usedMB) / r.totalMB)}%`}></span></div>
          <p>Mac ${gb(r.usedMB)} of ${gb(r.totalMB)} in use${tight(r) ? ", tight" : ""}</p>
          <p class="muted">Switchyard ${gb(r.ownMB)}${r.other.count ? ` · other Copilot ${r.other.count} (${gb(r.other.mb)})` : ""}${r.biggest && c.tone !== "good" ? ` · biggest: ${r.biggest.name} ${gb(r.biggest.mb)}` : ""}</p>
          ${r.queued.length > 0 && html`<p>Waiting for memory: ${r.queued.join("; ")}</p>`}
        </div>`}
        ${restart && html`<p class=${asking ? "warn" : "muted"} title=${b.restart!.waitingFor.join("\n")}>${restart}</p>`}
        ${b.newerUi && html`<p class="muted">An update is ready. It loads itself once you've been in another window for a few seconds.</p>
          <button type="button" class="small" title="Your unsent text and pictures are kept" onClick=${() => location.reload()}>Reload now</button>`}
        ${b.servers.length > 0 && html`<h3>Local servers</h3><ul class="servers">${b.servers.map((v) => {
          const by = v.session ? sessions.find((s) => s.id === v.session) : undefined;
          return html`<li key=${v.id}><span class=${`dot ${v.up ? "up" : "down"}`} role="img" aria-label=${v.up ? "running" : "not answering"}></span>
            <a href=${v.url} target="_blank" rel="noreferrer">${v.name}</a>
            <span class="muted">${[!v.up && "not answering", v.detail].filter(Boolean).join(" · ")}</span>
            ${by && html`<a class="muted" href=${`/next/s/${encodeURIComponent(by.id)}`} title="The conversation that started it">${by.title}</a>`}</li>`;
        })}</ul>`}
        <button type="button" class="ghost small" onClick=${() => read(false)}>What's new in Switchyard${news ? ` (${news.changes.length})` : ""}</button>
      </div>`}
    </div>
    ${reading && html`<${WhatsNew} changes=${reading.changes} update=${!!b.newerUi} onClose=${done} />`}`;
}

/** Puts focus inside a dialog when it opens, closes it on Escape, and gives focus back to what opened it. */
function useDialog(onClose: () => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".dialog")) { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", keys);
    return () => { document.removeEventListener("keydown", keys); if (opener?.isConnected) opener.focus(); };
  }, []);
  return box;
}

function WhatsNew({ changes, update, onClose }: { changes: Change[]; update: boolean; onClose: () => void }) {
  const box = useDialog(onClose);
  const label = (name: string) => name.replace(/\.[a-z]+$/i, "").replace(/^\d+-/, "").replaceAll("-", " ");
  return html`
    <div class="overlay" onClick=${onClose}>
      <div ref=${box} class="sheet-dialog" role="dialog" aria-modal="true" aria-labelledby="news-title" onClick=${(e: Event) => e.stopPropagation()}>
        <header><h2 id="news-title">What's new in Switchyard</h2><button type="button" class="ghost small" aria-label="Close" onClick=${onClose}>×</button></header>
        ${update && html`<p class="warn">This window hasn't loaded the newest of these yet. <button type="button" class="small" onClick=${() => location.reload()}>Reload now</button></p>`}
        ${!changes.length && html`<p class="note">Nothing new.</p>`}
        ${changes.map((c) => html`<article key=${c.sha}>
          <h3>${c.subject}</h3>
          ${c.summary && html`<p>${c.summary}</p>`}
          <time class="muted" datetime=${c.date}>${new Date(c.date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
          ${c.images.length > 0 && html`<div class="shots">${c.images.map((n) => {
            const src = `/api/changes/${c.sha}/image?name=${encodeURIComponent(n)}`;
            return html`<a href=${src} target="_blank"><img src=${src} alt=${`${c.subject}: ${label(n)}`} loading="lazy" /><span>${label(n)}</span></a>`;
          })}</div>`}
        </article>`)}
      </div>
    </div>`;
}

// One button with the count, in the worst one's color, that lists them; one with items opens its page.
function Notices({ notices }: { notices: Notice[] }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<string | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const wrap = usePopup(open, () => setOpen(false));
  if (!notices.length && !page) return null;
  const tone = notices.some((n) => n.severity === "error") ? "bad" : notices.some((n) => n.severity === "warning") ? "warn" : "info";
  const check = () => { setChecking(true); call("POST", "notices").catch(() => {}).finally(() => setChecking(false)); };
  const shown = page ? notices.find((n) => n.source === page && n.items) : undefined;
  return html`
    ${notices.length > 0 && html`<div class="fold notices" ref=${wrap}>
      <button type="button" class=${`ghost small chip ${tone}`} aria-expanded=${open} aria-label=${`${notices.length} notice${notices.length === 1 ? "" : "s"}`}
        title=${notices.map((n) => `${n.severity}: ${n.title}`).join("\n")} onClick=${() => setOpen(!open)}>! ${notices.length}</button>
      ${open && html`<div class="popup up notices-pop" role="dialog" aria-label="Notices">
        <ul>${notices.map((n) => html`<li key=${n.source + n.title} class=${n.severity} title=${`From ${n.source}`}>
          <span class="sev" role="img" aria-label=${n.severity}></span>
          <span>${n.items ? html`<button type="button" class="link" onClick=${() => { setOpen(false); setPage(n.source); }}>${n.title}</button>`
            : n.url ? html`<a href=${n.url} target="_blank" rel="noreferrer">${n.title}</a>` : n.title}
            ${n.detail && html`<span class="muted"> · ${n.detail}</span>`}</span></li>`)}</ul>
        <button type="button" class="ghost small" disabled=${checking} onClick=${check}>${checking ? "Checking…" : "Check again"}</button>
      </div>`}
    </div>`}
    ${page && html`<${NoticePage} source=${page} notice=${shown} onClose=${() => setPage(undefined)} />`}`;
}

function NoticePage({ source, notice, onClose }: { source: string; notice?: Notice; onClose: () => void }) {
  const box = useDialog(onClose);
  const path = `notices/${encodeURIComponent(source)}`;
  return html`
    <div class="overlay" onClick=${onClose}>
      <div ref=${box} class="sheet-dialog" role="dialog" aria-modal="true" aria-labelledby="notice-title" onClick=${(e: Event) => e.stopPropagation()}>
        <header><h2 id="notice-title">${notice?.title ?? "Nothing left to go through"}</h2><button type="button" class="ghost small" aria-label="Close" onClick=${onClose}>×</button></header>
        ${notice && html`<${NoticeItems} notice=${notice} act=${(action: string, target?: string | string[]) => call("POST", `${path}/act`, { action, ...actBody(target) })}
          image=${(name: string) => `/api/${path}/file?name=${encodeURIComponent(name)}`} />`}
      </div>
    </div>`;
}
