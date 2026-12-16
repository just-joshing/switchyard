// A row's topic chip, whose menu changes the topic or opens the topic in a window of its own, and
// the line naming what this window shows.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { listWindow, topicSlug, topicWindow, windowTopic } from "../ui/links.ts";
import { call, usePopup } from "./common.ts";
import { focusWindow, WINDOW } from "./windows.ts";

export function TopicChip({ id, title, topic, topics, open }: { id: string; title: string; topic: string; topics: string[]; open: string[] }) {
  const [shown, setShown] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const close = () => { setShown(false); setText(""); setError(""); };
  const wrap = usePopup(shown, close);
  const pop = useRef<HTMLDivElement>(null);
  const own = topicWindow(topic);

  // The list scrolls, so the menu is placed against the window to keep it from being clipped.
  useLayoutEffect(() => {
    const chip = wrap.current?.querySelector("button")?.getBoundingClientRect();
    const menu = pop.current;
    if (!shown || !chip || !menu) return;
    const below = chip.bottom + 4 + menu.offsetHeight < innerHeight;
    menu.style.top = `${below ? chip.bottom + 4 : Math.max(8, chip.top - 4 - menu.offsetHeight)}px`;
    menu.style.left = `${Math.max(8, Math.min(chip.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
    const list = wrap.current?.closest(".list");
    list?.addEventListener("scroll", close, { once: true });
    return () => list?.removeEventListener("scroll", close);
  }, [shown]);

  const act = async (p: Promise<unknown>) => {
    setError("");
    try { await p; close(); } catch (e: any) { setError(`Didn't work: ${e.message}`); }
  };
  const retag = (to: string) => act(call("PATCH", `sessions/${encodeURIComponent(id)}`, { topic: to }));
  const others = topics.filter((t) => t !== topic).slice(0, 8);

  return html`
    <span class="topic-wrap" ref=${wrap}>
      <button type="button" class="topic" aria-expanded=${shown} aria-label=${`Topic: ${topic}. Change it or open it in its own window`} onClick=${() => (shown ? close() : setShown(true))}>${topic}</button>
      ${shown && html`
        <div class="popup menu topic-menu" ref=${pop} role="group" aria-label=${`Topic of ${title}`}>
          ${WINDOW && WINDOW !== own && html`<button type="button" onClick=${() => act(focusWindow(own))}>${open.includes(own) ? `Go to the ${topic} window` : `Open ${topic} in its own window`}</button>`}
          <div class="label">Change topic</div>
          ${others.map((t) => html`<button type="button" onClick=${() => retag(t)}>${t}</button>`)}
          <form onSubmit=${(e: Event) => { e.preventDefault(); if (text.trim()) retag(text.trim()); }}>
            <label class="hidden" for=${`topic-${id}`}>New topic</label>
            <input id=${`topic-${id}`} value=${text} placeholder="New topic" autocomplete="off" onInput=${(e: any) => setText(e.target.value)} />
            <button class="small" disabled=${!text.trim()}>Set</button>
          </form>
          <button type="button" onClick=${() => retag("")}>Remove the topic</button>
          ${error && html`<div class="error" role="alert">${error}</div>`}
        </div>`}
    </span>`;
}

/**
 * What this window shows, once there's more than one: a topic window names its topic, and the
 * list window names the topics shown in windows of their own, each a button to go there.
 */
export function WindowBar({ open, topics }: { open: string[]; topics: string[] }) {
  if (!WINDOW) return null;
  const name = (slug: string) => topics.find((t) => topicSlug(t) === slug) ?? slug;
  const mine = windowTopic(WINDOW);
  const elsewhere = open.filter((w) => w !== WINDOW && windowTopic(w));
  if (!mine && !elsewhere.length) return null;
  const rest = listWindow(open) === WINDOW;
  return html`
    <div class="window-bar">
      ${mine && html`<span class="topic">${name(mine)}</span> <span>this window${rest ? ", and topics without a window" : ""}</span>`}
      ${!mine && html`<span>In their own windows:</span>`}
      ${!mine && elsewhere.map((w) => html` <button type="button" class="topic" title="Go to its window" onClick=${() => focusWindow(w).catch(() => {})}>${name(windowTopic(w)!)}</button>`)}
    </div>`;
}
