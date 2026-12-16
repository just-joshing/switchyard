// Pieces the new UI's screens share: its live events by key, Markdown, and popups.
import { useEffect, useRef } from "preact/hooks";
import { marked } from "marked";
import DOMPurify from "dompurify";

export { call } from "./api.ts";

/** Fired when the address changes within /next, so the page shows the screen for it. */
export const ROUTE_EVENT = "switchyard:route";
/** Moves to another screen of /next without reloading the page. */
export const go = (path: string) => {
  if (path !== location.pathname + location.search) history.pushState(null, "", path);
  dispatchEvent(new Event(ROUTE_EVENT));
};

export const TOUCH = matchMedia("(hover: none) and (pointer: coarse)").matches;

// Messages for one part of the page, by key: a thread's live events (its session id, or
// "<id>/<agentId>" for a sub-agent), an effort's new decisions ("decisions:<effortId>"), or text
// going back into a message box ("draft:<sessionId>").
const listeners = new Map<string, Set<(m: any) => void>>();
// Text for a message box that isn't showing, say after you switched conversations while a send failed,
// waits until that box shows again.
const parked = new Map<string, unknown[]>();
export const dispatch = (key: string, m: unknown) => {
  const set = listeners.get(key);
  if (set?.size) set.forEach((f) => f(m));
  else if (key.startsWith("draft:")) parked.set(key, [...(parked.get(key) ?? []), m]);
};
export function useEvents(key: string, on: (m: any) => void) {
  useEffect(() => {
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set.add(on));
    const waiting = parked.get(key);
    parked.delete(key);
    waiting?.forEach(on);
    return () => { set.delete(on); if (!set.size) listeners.delete(key); };
  }, [key]);
}

const SANITIZE = { FORBID_TAGS: ["form", "button", "textarea", "select", "style", "dialog"], FORBID_ATTR: ["style", "form", "formaction"] };
// A link to a session on this Mac opens it here; any other link opens in a new tab.
DOMPurify.addHook("afterSanitizeAttributes", (n) => {
  if (n.tagName !== "A") return;
  const to = URL.parse(n.getAttribute("href") ?? "", location.href);
  const id = to?.origin === location.origin || to?.hostname === "127.0.0.1" ? /^\/s\/([^/]+)$/.exec(to.pathname)?.[1] : undefined;
  if (id) n.setAttribute("href", `/next/s/${id}`);
  else { n.setAttribute("target", "_blank"); n.setAttribute("rel", "noopener noreferrer"); }
});
// Every streamed token draws the thread again, so each text is parsed and sanitized once.
const rendered = new Map<string, { __html: string }>();
export const md = (text = "", breaks = false) => {
  const key = `${breaks ? 1 : 0}${text}`;
  let hit = rendered.get(key);
  if (hit) rendered.delete(key);
  else hit = { __html: DOMPurify.sanitize(marked.parse(text, { async: false, breaks }) as string, SANITIZE) };
  rendered.set(key, hit);
  if (rendered.size > 1000) rendered.delete(rendered.keys().next().value!);
  return hit;
};

/** Closes a popup on Escape or a click outside it, and puts focus back on its button. */
export function usePopup(open: boolean, close: () => void) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); wrap.current?.querySelector("button")?.focus(); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    wrap.current?.querySelector<HTMLElement>(".popup select, .popup button, .popup a")?.focus({ preventScroll: true });
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [open]);
  return wrap;
}
