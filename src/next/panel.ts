// The panel beside a conversation: its goal, with done-when, steps and decisions, and what it made.
import { useEffect, useState } from "preact/hooks";
import { html } from "htm/preact";
import { madeRow, type Effort, type Made } from "./chat.ts";
import { ownPage } from "./canvas.ts";
import type { Session } from "./list.ts";
import { call, useEvents } from "./common.ts";

interface Decision { id: string; at: string; text: string; question?: string; why?: string; by: "user" | "agent" }

export function Panel({ session, effort, onCanvas }: { session: Session; effort?: Effort; onCanvas: (instanceId: string) => void }) {
  const goal = effort && !effort.scratch ? effort.goal : undefined;
  return html`
    ${goal && html`
      <section aria-label="Goal">
        <h2>Goal${goal.status !== "active" ? html` <span class="tag">${goal.status}</span>` : ""}</h2>
        <p>${goal.text}</p>
        ${goal.doneWhen && html`<h3>Done when</h3><p>${goal.doneWhen}</p>`}
        ${!!goal.steps?.length && html`
          <h3>Steps <span class="count">${goal.steps.filter((s) => s.done).length} of ${goal.steps.length}</span></h3>
          <ul class="steps">${goal.steps.map((s) => html`<li class=${s.done ? "done" : ""}><span role="img" aria-label=${s.done ? "Done" : "Not done"}>${s.done ? "☑" : "☐"}</span> ${s.text}</li>`)}</ul>`}
        <${Decisions} effortId=${effort!.id} />
      </section>`}
    <${MadeHere} session=${session} onCanvas=${onCanvas} />`;
}

/**
 * What the conversation and its helpers made or were handed, from the broker. It's fetched again when
 * the summary's count or status line changes. This conversation's own Pages and boards open beside the chat; a
 * helper's open in a new tab.
 */
function MadeHere({ session, onCanvas }: { session: Session; onCanvas: (instanceId: string) => void }) {
  const [made, setMade] = useState<Made[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  // Its status line changes when a PR it made moves on, though the count stays the same.
  useEffect(() => {
    let stale = false;
    call("GET", `sessions/${encodeURIComponent(session.id)}/made`).then((r) => { if (!stale) { setMade(r.made); setFailed(false); } }, () => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [session.id, session.made, session.conversation?.line]);
  // Files come in dozens, so they fold under one line below the rest.
  const files = made?.filter((m) => m.kind === "file") ?? [];
  return html`
    <section aria-label="Made here">
      <h2>Made here</h2>
      ${failed ? html`<p class="muted">Couldn't load what it made.</p>`
        : !made ? html`<p class="muted" role="status">Loading…</p>`
        : !made.length ? html`<p class="muted">Nothing yet. Pull requests, issues, docs, Pages and files it makes show here.</p>`
        : html`
          <ul class="made">${made.filter((m) => m.kind !== "file").map((m) => html`<${MadeRow} key=${m.url} m=${m} own=${m.sessionId === session.id} onCanvas=${onCanvas} />`)}</ul>
          ${files.length > 0 && html`<details class="files"><summary>${files.length} file${files.length === 1 ? "" : "s"}</summary>
            <ul class="made">${files.map((m) => html`<${MadeRow} key=${m.url} m=${m} own=${false} onCanvas=${onCanvas} />`)}</ul></details>`}`}
    </section>`;
}

function MadeRow({ m, own, onCanvas }: { m: Made; own: boolean; onCanvas: (instanceId: string) => void }) {
  const row = madeRow(m);
  return html`<li>
    <span class="tag">${row.tag}</span>
    <span>
      ${m.instanceId && own ? html`<button type="button" class="link" onClick=${() => onCanvas(m.instanceId!)}>${row.title}</button>`
        : m.kind === "file" ? html`<span title=${m.url}>${row.title}</span>`
        : html`<a href=${ownPage(m.url)} target="_blank" rel="noopener noreferrer">${row.title}</a>`}
      ${row.status && html`<span class="muted"> · ${row.status}</span>`}
    </span></li>`;
}

function Decisions({ effortId }: { effortId: string }) {
  const [list, setList] = useState<Decision[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    call("GET", `efforts/${encodeURIComponent(effortId)}/decisions`).then((r) => { setList(r.decisions); setFailed(false); }, () => setFailed(true));
  }, [effortId, rev]);
  useEvents(`decisions:${effortId}`, () => setRev((n) => n + 1));
  if (failed) return html`<p class="muted">Couldn't load its decisions.</p>`;
  if (!list?.length) return null;
  return html`
    <details class="decisions">
      <summary>${list.length} decision${list.length === 1 ? "" : "s"}</summary>
      <ol>${list.map((d) => html`<li key=${d.id}>
        <p>${d.text}</p>
        <p class="muted">${new Date(d.at).toLocaleDateString([], { month: "short", day: "numeric" })}${d.by === "agent" ? " · recorded by a session" : ""}${d.why ? ` · ${d.why}` : ""}</p></li>`)}</ol>
    </details>`;
}
