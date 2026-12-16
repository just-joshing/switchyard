// Landing spots: the add-ons (README, "Add-ons") as buttons above the list. Each opens full-window at
// /next/a/<id>.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { askOk } from "../ui/dialog.ts";
import { call } from "./api.ts";
import { actBody, NoticeItems, type Notice } from "./notices.ts";

/** An add-on as the broker sends it (hub.ts addons()): a pinned Page, or a folder's app or items. */
export interface AddOn { id: string; kind: "page" | "app" | "items"; sessionId?: string; instanceId?: string; name: string; icon?: string; description?: string; count?: number; rev?: number; gone?: boolean; error?: string; disabled?: boolean }

export const addOnPath = (id: string) => `/next/a/${encodeURIComponent(id)}`;
export const shownAddOn = (path: string) => { const m = /^\/next\/a\/([^/]+)$/.exec(path); return m ? decodeURIComponent(m[1]) : undefined; };

/** What a spot's button shows: its icon, else its name's first letter, and its number while it's on. */
export function spot(a: AddOn): { icon: string; count?: number; label: string } {
  const icon = a.icon || [...a.name][0]?.toUpperCase() || "?";
  const count = !a.disabled && a.count ? a.count : undefined;
  const label = [a.name, a.disabled ? "turned off" : count ? `${count} waiting` : "", a.error ? "has a problem" : ""].filter(Boolean).join(", ");
  return { icon, count, label };
}

const theme = () => document.documentElement.dataset.theme ?? "night";

export function Spots({ addons }: { addons: AddOn[] }) {
  if (!addons.length) return null;
  return html`
    <nav class="spots" aria-label="Landing spots">
      ${addons.map((a) => {
        const s = spot(a);
        return html`<a class=${`spot${a.disabled ? " off" : ""}`} href=${addOnPath(a.id)} aria-label=${s.label} title=${a.description || s.label}>
          <span aria-hidden="true">${s.icon}</span>
          <span class="name" aria-hidden="true">${a.name}</span>
          ${a.error ? html`<span class="n bad" aria-hidden="true">!</span>` : s.count && html`<span class="n" aria-hidden="true">${s.count}</span>`}
        </a>`;
      })}
    </nav>`;
}

// An add-on filling the window. A pinned Page stays live as its session changes it. A folder's app
// runs walled off in its own origin (AppFrame).
export function AddOnScreen({ addon, loading }: { addon?: AddOn; loading: boolean }) {
  useEffect(() => { if (addon) document.title = `${addon.name} · Switchyard`; }, [addon?.name]);
  // A pinned Page passes ⌘R up (ui/page.html), since a keypress inside it never reaches this page.
  useEffect(() => {
    const reload = (e: MessageEvent) => { if (e.origin === location.origin && e.data?.type === "switchyard:reload") location.reload(); };
    addEventListener("message", reload);
    return () => removeEventListener("message", reload);
  }, []);
  const [failed, setFailed] = useState("");
  const toggle = () => addon && call("PATCH", `addons/${encodeURIComponent(addon.id)}`, { disabled: !addon.disabled }).then(() => setFailed(""), (e) => setFailed(e.message));
  return html`
    <div class="addon">
      <header>
        <a href="/next">← Conversations</a>
        ${addon && html`<h1>${addon.icon} ${addon.name}</h1>`}
        ${addon?.description && html`<span class="desc">${addon.description}</span>`}
        ${addon?.kind === "page" && html`<a href=${`/next/s/${encodeURIComponent(addon.sessionId!)}`}>Its conversation</a>`}
        ${addon && addon.kind !== "page" && html`<button class="ghost small" aria-pressed=${!addon.disabled} onClick=${toggle}>${addon.disabled ? "Turn on" : "Turn off"}</button>`}
      </header>
      ${(addon?.error || failed) && html`<div class="error" role="alert">${addon?.error || failed}</div>`}
      ${!addon ? html`<p class="note" role="status">${loading ? "Loading…" : "That add-on isn't here any more."}</p>`
        : addon.disabled ? html`<p class="note">${addon.name} is turned off on this Mac. Its scripts don't run until you turn it on, and its state is kept.</p>`
        : addon.kind === "page" ? (addon.gone ? html`<p class="note">This page is gone from its session.</p>`
          : html`<iframe src=${`/ui/page.html?session=${encodeURIComponent(addon.sessionId!)}&id=${encodeURIComponent(addon.instanceId!)}`} title=${addon.name} sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>`)
        : addon.kind === "app" ? html`<${AppFrame} key=${addon.id} addon=${addon} />`
        : html`<${AddOnItems} key=${addon.id} addon=${addon} />`}
    </div>`;
}

// A folder's list of things to go through, read from its script when it opens, when its count
// changes and after each button.
function AddOnItems({ addon }: { addon: AddOn }) {
  const path = `addons/${encodeURIComponent(addon.id)}`;
  const [notices, setNotices] = useState<Notice[] | undefined>(undefined);
  const [failed, setFailed] = useState("");
  const load = (fresh: boolean) => call("GET", `${path}/items${fresh ? "?fresh=1" : ""}`).then((r) => { setNotices(r.notices); setFailed(""); }, (e) => setFailed(e.message));
  useEffect(() => { void load(true); }, [addon.id]);
  const first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else void load(false); }, [addon.count]);
  return html`
    <main class="screen items-page">
      ${failed && html`<p class="error" role="alert">Couldn't read its list: ${failed}</p>`}
      ${!notices && !failed && html`<p class="note" role="status">Loading…</p>`}
      ${notices && !notices.length && html`<p class="note">Nothing to go through.</p>`}
      ${notices?.map((n, i) => html`<section key=${i}>
        <h2>${n.title}</h2>
        <${NoticeItems} notice=${n} act=${(action: string, target?: string | string[]) => call("POST", `${path}/act`, { action, ...actBody(target) }).finally(() => load(false))}
          image=${(name: string) => `/${path}/files/${name.split("/").map(encodeURIComponent).join("/")}`} />
      </section>`)}
    </main>`;
}

/** A folder's app, in an iframe with an origin of its own, and the switchyard.* calls it makes (ui/addon-client.js). Today's UI uses it too. */
export function AppFrame({ addon }: { addon: AddOn }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const path = `addons/${encodeURIComponent(addon.id)}`;
  // Later theme changes reach the page as a message; a new address would reload it.
  const [initialTheme] = useState(theme);
  const post = (m: unknown) => frame.current?.contentWindow?.postMessage(m, "*");
  useEffect(() => {
    const answer = async (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.type !== "switchyard:addon") return;
      const { id, op, args } = e.data;
      const reply = (result?: unknown, error?: string) => post({ type: "switchyard:addon-reply", id, result, error });
      try {
        if (op === "state") reply((await call("GET", `${path}/state`)).state);
        else if (op === "save") reply((await call("PATCH", `${path}/state`, { patch: args })).state);
        else if (op === "run") reply((await call("POST", `${path}/run`, { action: String(args?.action ?? ""), data: args?.data })).result);
        else if (op === "ask") {
          const text = String(args?.text ?? "").slice(0, 8000);
          if (!text || !await askOk({ title: `${addon.name} wants to start a session with this message:`, text, ok: "Start session" })) return reply(false);
          await call("POST", "efforts/scratch/sessions", { prompt: `From the ${addon.name} add-on: ${text}`, name: `${addon.name}: ${text.slice(0, 40)}` });
          reply(true);
        } else reply(undefined, `switchyard has no ${op}`);
      } catch (err) { reply(undefined, (err as Error).message); }
    };
    addEventListener("message", answer);
    const themes = new MutationObserver(() => post({ type: "switchyard:theme", theme: theme() }));
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => { removeEventListener("message", answer); themes.disconnect(); };
  }, [addon.id]);
  // A changed state, whether the page saved it or its script or a job did, goes to the page.
  const firstRev = useRef(addon.rev);
  useEffect(() => {
    if (addon.rev === firstRev.current) return;
    call("GET", `${path}/state`).then((r) => post({ type: "switchyard:addon-state", state: r.state }), () => {});
  }, [addon.rev]);
  return html`<iframe ref=${frame} class="canvas" src=${`/${path}/?theme=${encodeURIComponent(initialTheme)}`} title=${addon.name}
    sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"></iframe>`;
}
