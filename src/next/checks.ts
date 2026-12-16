// A conversation's watches and scheduled prompts, each with a Stop. A watch is a script Switchyard
// runs on a schedule that wakes the conversation only when its output changes; a scheduled prompt
// (/every, /after) wakes it to run the same prompt each time.
import { useState } from "preact/hooks";
import { html } from "htm/preact";
import { call } from "./api.ts";
import type { Session } from "./list.ts";

export interface Watch { id: string; name: string; status?: string; failed: boolean; everyMs: number; checkedAt?: string; changedAt?: string; until?: string }
export interface Prompt { id: number; when: string; next: string; text: string }

/** An interval the way people say it: 30s, 15m, 2h, 1.5h, 3d. */
export function every(ms: number): string {
  const n = (v: number) => String(Math.round(v * 10) / 10);
  return ms < 60_000 ? `${n(ms / 1000)}s` : ms < 3_600_000 ? `${n(ms / 60_000)}m` : ms < 86_400_000 ? `${n(ms / 3_600_000)}h` : `${n(ms / 86_400_000)}d`;
}

const clock = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const same = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], same ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
};

export function Checks({ session, run }: { session: Session; run: (p: Promise<unknown>) => Promise<boolean> }) {
  const [stopping, setStopping] = useState<string | undefined>(undefined);
  const watches = session.watches ?? [], prompts = session.prompts ?? [];
  if (!watches.length && !prompts.length) return null;
  const stop = (key: string, p: Promise<unknown>) => { setStopping(key); run(p).finally(() => setStopping(undefined)); };
  const id = encodeURIComponent(session.id);
  return html`
    <ul class="checks banner" aria-label="Watches and scheduled prompts">
      ${watches.map((w) => html`<li key=${`w${w.id}`} class=${w.failed ? "failed" : ""} title=${`Runs every ${every(w.everyMs)}, and wakes the conversation only when its output ${w.until ? `changes or matches ${w.until}` : "changes"}.`}>
        <span class="kind">Watch</span><b>${w.name}</b><span class="what">${w.status ?? "not run yet"}</span><span class="muted">every ${every(w.everyMs)}</span>
        <button type="button" class="ghost small" disabled=${stopping === `w${w.id}`} aria-label=${`Stop watch ${w.name}`}
          onClick=${() => stop(`w${w.id}`, call("DELETE", `sessions/${id}/watches/${encodeURIComponent(w.id)}`))}>Stop</button></li>`)}
      ${prompts.map((p) => html`<li key=${`p${p.id}`} title=${p.text}>
        <span class="kind">Prompt</span><span class="what">${p.text}</span><span class="muted">${p.when}${session.live === false ? " · waits while it's parked" : p.next && clock(p.next) ? ` · next ${clock(p.next)}` : ""}</span>
        <button type="button" class="ghost small" disabled=${stopping === `p${p.id}`} aria-label=${`Stop scheduled prompt: ${p.text}`}
          onClick=${() => stop(`p${p.id}`, call("POST", `sessions/${id}/command`, { name: "every", input: `stop ${p.id}` }))}>Stop</button></li>`)}
    </ul>`;
}
