// The canvases a conversation's sessions open (Pages, Choices), beside the chat or over it.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { freshCanvases } from "../ui/canvases.ts";
import { call, usePopup } from "./common.ts";
import type { Session } from "./list.ts";

// Switchyard's own Pages and boards load from whichever address this page was opened at, so they work
// from the phone too. Any other canvas, such as an extension's, keeps its own server.
export const ownPage = (url: string) => {
  const u = URL.parse(url);
  return u && (u.hostname === "127.0.0.1" || u.hostname === "localhost") && /^\/ui\/(page|choices)\.html$/.test(u.pathname) ? `${u.pathname}${u.search}` : url;
};

/** Which canvas shows: the newest one the agent opened comes to the front, until you hide the pane. */
/** `ready` says its history has loaded, so the canvases it lists then are old ones, not new. */
export function useCanvases(session: Session | undefined, ready: boolean, run: (p: Promise<unknown>) => Promise<boolean>) {
  const list = session?.canvases ?? [];
  const open = list.filter((c) => c.url && !c.closed);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [hidden, setHidden] = useState(true);
  const seen = useRef<Set<string> | undefined>(undefined);
  const key = list.map((c) => `${c.instanceId}${c.closed ? "-" : ""}`).join();
  useEffect(() => { seen.current = undefined; setHidden(true); setPicked(undefined); }, [session?.id]);
  useEffect(() => {
    if (!session || !ready) return;
    const first = !seen.current;
    const { fresh, seen: next } = freshCanvases(seen.current ?? [], list);
    seen.current = next;
    if (!first && fresh.length) { setPicked(fresh[fresh.length - 1]); setHidden(false); }
  }, [session?.id, key, ready]);
  const shown = hidden ? undefined : open.find((c) => c.instanceId === picked) ?? open[open.length - 1];
  const front = (instanceId: string) => { setPicked(instanceId); setHidden(false); };
  // A closed one is reopened first, since only open canvases can show.
  const show = (instanceId: string) => {
    if (!list.find((c) => c.instanceId === instanceId)?.closed) return front(instanceId);
    run(call("POST", `sessions/${session!.id}/canvas-reopen`, { instanceId })).then((ok) => ok && front(instanceId));
  };
  return { list, shown, show, hide: () => setHidden(true) };
}

export function CanvasMenu({ canvases }: { canvases: ReturnType<typeof useCanvases> }) {
  const [open, setOpen] = useState(false);
  const wrap = usePopup(open, () => setOpen(false));
  if (!canvases.list.length) return null;
  const pick = (c: (typeof canvases.list)[number]) => {
    setOpen(false);
    canvases.show(c.instanceId);
  };
  return html`<div class="fold" ref=${wrap}>
    <button type="button" class="ghost small" aria-expanded=${open} aria-label=${`Canvases: ${canvases.list.length}`} onClick=${() => setOpen(!open)}>▦ ${canvases.list.length}</button>
    ${open && html`<div class="popup menu">${[...canvases.list].reverse().map((c) => html`
      <button type="button" class="ghost" aria-current=${c === canvases.shown ? "true" : undefined} onClick=${() => pick(c)}>${c.title}${c.closed && html`<span class="muted"> · closed</span>`}</button>`)}</div>`}
  </div>`;
}

export function CanvasPane({ canvas, onHide }: { canvas: { instanceId: string; title: string; url?: string }; onHide: () => void }) {
  return html`
    <section class="canvas" aria-label=${canvas.title}>
      <button type="button" class="ghost small hide" aria-label=${`Hide ${canvas.title}`} onClick=${onHide}>×</button>
      <iframe key=${canvas.instanceId} src=${ownPage(canvas.url!)} title=${canvas.title} sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>
    </section>`;
}
