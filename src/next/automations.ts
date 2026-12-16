// The Automations screen: each automation with its trigger, state and last run, Run now and Pause,
// and a box that starts a session to set up a new one.
import { useState } from "preact/hooks";
import { html } from "htm/preact";
import { call, go } from "./common.ts";
import { automationState, runHolds, runMark, type RunMark } from "./places.ts";
import { useBroker, type Automation } from "./state.ts";
import type { Session } from "./list.ts";

const MARK: Record<RunMark, [string, string]> = { none: ["·", "Not run yet"], failed: ["!", "Failed"], needs: ["?", "Needs you"], working: ["", "Running"], done: ["✓", "Done"] };
const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");
const runLink = (id: string) => `/next/s/${encodeURIComponent(id)}`;

export function Automations({ sessions, loading }: { sessions: Record<string, Session>; loading: boolean }) {
  const { automations } = useBroker();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const create = async (e: Event) => {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      const s = await call("POST", "automations", { text });
      setText("");
      go(runLink(s.id));
    } catch (err: any) {
      setError(`Couldn't start it: ${err.message}`);
    } finally {
      setSending(false);
    }
  };

  return html`
    <main class="screen" aria-labelledby="automations-title">
      <a class="back" href="/next">← Conversations</a>
      <h1 id="automations-title">Automations</h1>
      <p class="note">Sessions Switchyard starts on a schedule, or when something new turns up.</p>
      <form class="automation-new" onSubmit=${create}>
        <label class="hidden" for="automation-new">Describe a new automation</label>
        <textarea id="automation-new" rows="2" value=${text} readOnly=${sending} placeholder="Describe a new automation, like “every Monday at 9, list my PRs that need a review”. A session sets it up."
          onInput=${(e: any) => setText(e.target.value)} onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) create(e); }}></textarea>
        <button class="small" disabled=${sending || !text.trim()}>${sending ? "Starting…" : "New automation"}</button>
        ${error && html`<p class="error" role="alert">${error}</p>`}
      </form>
      ${loading ? html`<p class="note" role="status">Loading…</p>`
        : !automations.length ? html`<p class="note">No automations yet. Describe one above, or see the Automations section of Switchyard's README.</p>`
        : html`<ul class="automations">${automations.map((a) => html`<${AutomationRow} key=${a.id} a=${a} sessions=${sessions} />`)}</ul>`}
    </main>`;
}

function AutomationRow({ a, sessions }: { a: Automation; sessions: Record<string, Session> }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const last = a.runs[0];
  const mark: RunMark = a.error || a.problem ? "failed" : runMark(last, sessions);
  const [sign, label] = a.paused ? ["‖", "Paused"] : MARK[mark];
  const state = automationState(a, sessions, when);
  const act = async (method: string, path: string, body?: unknown) => {
    setSending(true);
    setError("");
    try { await call(method, path, body); } catch (e: any) { setError(`Didn't work: ${e.message}`); } finally { setSending(false); }
  };
  const path = `automations/${encodeURIComponent(a.id)}`;

  return html`
    <li class=${`automation ${a.paused ? "paused" : mark}`}>
      <span class="sig" role="img" aria-label=${label} title=${label}>${sign}</span>
      <div class="what">
        <button type="button" class="link name" aria-expanded=${open} onClick=${() => setOpen(!open)}>${a.name}</button>
        ${!a.error && html`<span class="muted"> · ${a.trigger}</span>`}
        ${state && html`<p class=${a.error || a.problem ? "bad" : "muted"}>${state}</p>`}
        ${a.skipped && !a.error && html`<p class="muted">${a.skipped}</p>`}
        ${last && html`<p>${last.sessionId
          ? html`<a href=${runLink(last.sessionId)} title=${last.reason}>Last run ${when(last.at)}</a>`
          : html`<span class="bad" title=${last.error}>Couldn't start ${when(last.at)}</span>`}</p>`}
        ${error && html`<p class="error" role="alert">${error}</p>`}
        ${open && html`
          <div class="automation-detail">
            <p class="muted"><code>${tilde(a.file)}</code></p>
            <pre>${a.prompt}</pre>
            ${a.runs.length > 0 && html`<h2>Runs</h2><ul>${a.runs.map((r) => html`<li>
              ${r.sessionId ? html`<a href=${runLink(r.sessionId)}>${when(r.at)}</a>` : when(r.at)}
              <span class="muted" title=${r.reason}> · ${r.error ? `couldn't start: ${r.error}` : r.item ?? r.reason}</span></li>`)}</ul>`}
          </div>`}
      </div>
      <div class="acts">
        <button type="button" class="small" disabled=${sending || !!a.error || a.starting || runHolds(a, sessions)} onClick=${() => act("POST", `${path}/run`)}>Run now</button>
        <button type="button" class="small" disabled=${sending || !!a.error} title=${a.paused ? "Start running it again" : "Stop it running on this Mac until you resume it"}
          onClick=${() => act("PATCH", path, { paused: !a.paused })}>${a.paused ? "Resume" : "Pause"}</button>
      </div>
    </li>`;
}
