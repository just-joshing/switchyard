// ⌘K: finds conversations, open and closed, and what they made (GET /api/search), and opens one.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { call, go, TOUCH } from "./common.ts";
import { HIT_KIND, hitLine, hitTarget, recentHits, type Hit } from "./places.ts";
import type { Session } from "./list.ts";

/** Fired to open the finder from a button; ⌘K opens it from anywhere. */
export const FIND_EVENT = "switchyard:find";
export const openFinder = () => dispatchEvent(new Event(FIND_EVENT));

export function Finder({ sessions }: { sessions: Session[] }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o); }
    };
    addEventListener(FIND_EVENT, show);
    addEventListener("keydown", keys);
    return () => { removeEventListener(FIND_EVENT, show); removeEventListener("keydown", keys); };
  }, []);
  return open ? html`<${FinderBox} sessions=${sessions} onClose=${() => setOpen(false)} />` : null;
}

function FinderBox({ sessions, onClose }: { sessions: Session[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ q: string; hits: Hit[]; error?: string } | undefined>(undefined);
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, []);
  // Searches once typing pauses; an answer that arrives after a newer search started is dropped.
  useEffect(() => {
    if (!q.trim()) return setFound(undefined);
    let stale = false;
    const t = setTimeout(() => call("GET", `search?q=${encodeURIComponent(q)}`).then(
      (r) => { if (!stale) { setFound({ q, hits: r.hits ?? [] }); setI(0); } },
      (e) => { if (!stale) setFound({ q, hits: [], error: e.message }); }), 150);
    return () => { stale = true; clearTimeout(t); };
  }, [q]);

  const typed = !!q.trim();
  // Until the answer for what's typed now arrives, nothing shows, so Enter can't open an older query's hit.
  const hits = typed ? (found?.q === q ? found.hits : []) : recentHits(sessions);
  const pick = (h: Hit) => {
    const to = hitTarget(h);
    onClose();
    if ("path" in to) go(to.path);
    else window.open(to.url, "_blank", "noopener");
  };
  const status = !typed ? "" : !found || found.q !== q ? "Searching…" : found.error ? `Couldn't search: ${found.error}` : !hits.length ? `Nothing matches “${q}”.` : "";

  return html`
    <div class="overlay finder-shade" onMouseDown=${(e: MouseEvent) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="finder" role="dialog" aria-modal="true" aria-label="Search">
        <input ref=${input} type="search" placeholder=${TOUCH ? "Search conversations, PRs, Pages and docs" : "Search conversations, PRs, Pages and docs (⌘K)"}
          aria-label="Search conversations, PRs, Pages and docs" role="combobox" aria-expanded="true" aria-controls="finder-hits" aria-autocomplete="list"
          aria-activedescendant=${hits[i] ? `hit-${i}` : undefined} value=${q}
          onInput=${(e: any) => { setQ(e.target.value); setI(0); }}
          onKeyDown=${(e: KeyboardEvent) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(i + 1, hits.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(i - 1, 0)); }
            else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); if (hits[i]) pick(hits[i]); }
            else if (e.key === "Escape") { e.preventDefault(); onClose(); }
            else if (e.key === "Tab") e.preventDefault();
          }} />
        ${!typed && hits.length > 0 && html`<p class="finder-note">Recent conversations</p>`}
        <ul id="finder-hits" role="listbox" aria-label="Matches">
          ${hits.map((h, n) => html`
            <li key=${`${h.kind} ${h.sessionId} ${h.url ?? ""}`} id=${`hit-${n}`} role="option" aria-selected=${n === i} class=${`hit${n === i ? " sel" : ""}`}
              onMouseMove=${() => n !== i && setI(n)} onClick=${() => pick(h)}>
              <span class="tag">${HIT_KIND[h.kind]}</span>
              <span class="text">
                <span class="title">${h.title}</span>
                ${hitLine(h) && html`<span class="line">${hitLine(h)}</span>`}
              </span>
            </li>`)}
        </ul>
        ${status && html`<p class="finder-note" role="status">${status}</p>`}
      </div>
    </div>`;
}
