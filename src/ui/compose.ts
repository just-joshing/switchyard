// Talking to a conversation: the message box, and answering the questions it asks.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { choiceLabel, unmarked } from "./ask.ts";
import { call, dispatch, go, md, TOUCH, useEvents } from "./common.ts";
import type { Session } from "./list.ts";
import { typedHere } from "./windows.ts";
import type { Picture } from "./pictures.ts";
import { useAttach } from "./attach.ts";
import { sendingWhile } from "./keep.ts";
import { formContent, formFields, startValues, type Field } from "./forms.ts";
import { ModelPicker } from "./picker.ts";
import { findCommand, suggest, type Command, type Suggestion } from "./slash.ts";
import { models } from "./models.ts";

export interface Pending {
  requestId: string; kind: "ask" | "form" | "plan" | "permission"; question: string; choices?: string[]; allowFreeform?: boolean;
  permission?: { title: string; intention?: string; command?: string; paths?: string[]; url?: string; tool?: string; args?: string; diff?: string; warning?: string; sessionLabel?: string }; actions?: string[]; recommended?: string; planContent?: string;
  /** A form's JSON schema, or for mode "url" the page where it's filled in. */
  schema?: unknown; mode?: "form" | "url"; url?: string;
}

// What's typed into a question's answer stays in the tab until it's sent, like the message box's
// draft, so an update reload or a reconnect that redraws the question doesn't lose it.
const ANSWER = (sessionId: string, requestId: string) => `switchyard:next:answer:${sessionId}:${requestId}`;
function useKept<T>(key: string, start: () => T): [T, (update: (cur: T) => T) => void, () => void] {
  const [value, setValue] = useState<T>(() => { const kept = sessionStorage.getItem(key); return kept ? JSON.parse(kept) : start(); });
  const set = (update: (cur: T) => T) => setValue((cur) => { const v = update(cur); sessionStorage.setItem(key, JSON.stringify(v)); return v; });
  return [value, set, () => sessionStorage.removeItem(key)];
}

/** A question the agent is waiting on, answered in the chat. */
export function Question({ p, sessionId, onAnswer }: { p: Pending; sessionId: string; onAnswer: (r: unknown) => Promise<boolean> }) {
  const key = ANSWER(sessionId, p.requestId);
  const [text, keepText, forget] = useKept(key, () => "");
  const setText = (v: string) => keepText(() => v);
  const [sending, setSending] = useState(false);
  const send = async (r: unknown) => { setSending(true); if (await onAnswer(r)) forget(); else setSending(false); };
  const head = html`<div class="md" dangerouslySetInnerHTML=${md(p.permission?.title ?? (p.kind === "plan" ? p.planContent ?? p.question : p.question), true)}></div>`;
  let body;
  if (p.kind === "permission") {
    // Everything the runtime says it would touch, so Allow is never a blind click.
    const v = p.permission ?? { title: p.question };
    const note = text.trim() || undefined;
    body = html`
    ${v.intention && html`<p class="muted">${v.intention}</p>`}
    ${v.command && html`<pre>${v.command}</pre>`}
    ${v.paths?.map((path) => html`<code class="target">${path}</code>`)}
    ${v.url && html`<code class="target">${v.url}</code>`}
    ${v.tool && !v.title.includes(v.tool) && html`<code class="target">${v.tool}</code>`}
    ${v.args && html`<details><summary>Arguments</summary><pre>${v.args}</pre></details>`}
    ${v.diff && html`<details><summary>Changes</summary><pre>${v.diff}</pre></details>`}
    ${v.warning && html`<p class="warn" role="note">${v.warning}</p>`}
    <label class="hidden" for=${`deny-${p.requestId}`}>What to do instead</label>
    <input id=${`deny-${p.requestId}`} class="deny-note" value=${text} placeholder="Note for Copilot if you deny (optional; without one the run stops)" onInput=${(e: any) => setText(e.target.value)}
      onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && note) { e.preventDefault(); send({ choice: "deny", feedback: note }); } }} />
    <div class="choices"><button type="button" class="primary small" disabled=${sending} onClick=${() => send({ choice: "once" })}>Allow</button>
      ${v.sessionLabel && html`<button type="button" class="small" disabled=${sending} onClick=${() => send({ choice: "session" })}>${v.sessionLabel}</button>`}
      <button type="button" class="small" disabled=${sending} onClick=${() => send({ choice: "deny", feedback: note })}>${note ? "Deny and tell Copilot" : "Deny"}</button></div>`;
  }
  else if (p.kind === "plan") body = html`<div class="choices">
    ${(p.actions?.length ? p.actions : ["approve"]).map((a) => html`<button type="button" class=${`small${a === p.recommended ? " primary" : ""}`} disabled=${sending} onClick=${() => send({ approved: true, selectedAction: a })}>${a}</button>`)}
    <button type="button" class="small" disabled=${sending} onClick=${() => send({ approved: false })}>Reject</button></div>`;
  else if (p.kind === "form") body = html`<${Form} p=${p} keptAs=${key} sending=${sending} send=${send} />`;
  else {
    const labels = unmarked((p.choices ?? []).map((c) => choiceLabel(c).label));
    body = html`
      ${!!p.choices?.length && html`<div class="choices">${p.choices.map((c, i) => html`<button type="button" class=${`small${choiceLabel(c).recommended ? " rec" : ""}`} disabled=${sending} onClick=${() => send({ answer: c, wasFreeform: false })}>${labels[i]}${choiceLabel(c).recommended && html`<span class="hidden"> (recommended)</span>`}</button>`)}</div>`}
      ${p.allowFreeform !== false && html`<form class="own" onSubmit=${(e: Event) => { e.preventDefault(); if (text.trim()) send({ answer: text.trim(), wasFreeform: true }); }}>
        <label class="hidden" for=${`own-${p.requestId}`}>Your answer</label>
        <input id=${`own-${p.requestId}`} value=${text} placeholder=${p.choices?.length ? "Or write your own answer" : "Your answer"} onInput=${(e: any) => setText(e.target.value)} />
        <button class="small" disabled=${sending || !text.trim()}>Answer</button></form>`}`;
  }
  return html`<section class="ask" aria-label="Question for you" aria-busy=${sending}>${head}${body}</section>`;
}

// A form's fields, or for one filled in on a web page, its link. Decline tells the agent no.
function Form({ p, keptAs, sending, send }: { p: Pending; keptAs: string; sending: boolean; send: (r: unknown) => void }) {
  const { fields, unsupported } = formFields(p.schema);
  const [values, setValues] = useKept<Record<string, unknown>>(keptAs, () => startValues(fields));
  const { content, missing } = formContent(fields, values);
  const set = (key: string, v: unknown) => setValues((cur) => ({ ...cur, [key]: v }));
  const id = (key: string) => `form-${p.requestId}-${key}`;
  const decline = html`<button type="button" class="small" disabled=${sending} onClick=${() => send({ action: "decline" })}>Decline</button>`;
  if (p.mode === "url") {
    const safe = /^https?:\/\//i.test(p.url ?? "");
    return html`
      <p>${safe ? html`<a href=${p.url} target="_blank" rel="noopener noreferrer">${p.url}</a>` : html`<code>${p.url ?? "(no address given)"}</code>`}</p>
      <div class="choices"><button type="button" class="primary small" disabled=${sending || !safe} onClick=${() => send({ action: "accept" })}>Done</button>${decline}</div>`;
  }
  const control = (f: Field) => {
    if (f.kind === "multi") return html`<fieldset><legend>${f.label}${f.required ? " *" : ""}</legend>
      ${f.options!.map((o) => html`<label class="check"><input type="checkbox" checked=${((values[f.key] as string[]) ?? []).includes(o.value)}
        onChange=${(e: any) => set(f.key, e.target.checked ? [...((values[f.key] as string[]) ?? []), o.value] : ((values[f.key] as string[]) ?? []).filter((v) => v !== o.value))} /> ${o.label}</label>`)}</fieldset>`;
    if (f.kind === "check") return html`<label class="check"><input type="checkbox" checked=${values[f.key] === true} onChange=${(e: any) => set(f.key, e.target.checked)} /> ${f.label}</label>`;
    const label = html`<label for=${id(f.key)}>${f.label}${f.required ? " *" : ""}</label>`;
    if (f.kind === "select") return html`${label}<select id=${id(f.key)} value=${(values[f.key] as string) ?? ""} onChange=${(e: any) => set(f.key, e.target.value)}>
      <option value="">—</option>${f.options!.map((o) => html`<option value=${o.value}>${o.label}</option>`)}</select>`;
    return html`${label}<input id=${id(f.key)} type=${f.kind === "text" ? "text" : "number"} step=${f.kind === "integer" ? "1" : undefined} value=${(values[f.key] as string) ?? ""} onInput=${(e: any) => set(f.key, e.target.value)} />`;
  };
  return html`
    <form class="fields" onSubmit=${(e: Event) => { e.preventDefault(); if (!missing.length && !unsupported.length) send({ action: "accept", content }); }}>
      ${fields.map((f) => html`<div class="field" key=${f.key}>${control(f)}${f.hint && html`<small class="muted">${f.hint}</small>`}</div>`)}
      ${unsupported.length > 0 && html`<p class="muted">Switchyard can't fill in ${unsupported.join(", ")}. Decline, or answer it in a terminal.</p>`}
      <div class="choices">
        <button class="primary small" disabled=${sending || missing.length > 0 || unsupported.length > 0} title=${missing.length ? `Fill in ${missing.join(", ")} first` : undefined}>Submit</button>${decline}
      </div>
    </form>`;
}

type Ran = { kind: string; text?: string; prefill?: string; title?: string; options?: { name: string }[]; error?: boolean };
// "/exit", "/every 15m …" and the agent's own commands run as commands. Text that only starts with a
// slash, like "/Users/…", isn't one of them, so it goes as a message.
const SLASH = /^\/([\w.:-]+)(?:\s+([\s\S]*))?$/;
const said = (r: Ran) => r.kind === "choose" ? `${r.title ?? "Pick one"}: ${(r.options ?? []).map((o) => o.name).join(", ")}` : r.text ?? "";

const DRAFT = (id: string) => `switchyard:next:draft:${id}`;
const PICTURES = (id: string) => `switchyard:next:pictures:${id}`;
/** A message going back into the box: one taken back from the queue, or one that failed to send. */
export interface Back { text: string; images: Picture[] }

/** Sends, steers or queues: Enter sends, and while it works Enter steers it at its next step and ⌃Enter queues for after the run. */
export function Composer({ session, busy, run }: { session: Session; busy: boolean; run: (p: Promise<unknown>) => Promise<boolean> }) {
  const [text, setText] = useState(sessionStorage.getItem(DRAFT(session.id)) ?? "");
  const [sending, setSending] = useState(false);
  const change = (update: (cur: string) => string) => setText((cur) => { const v = update(cur); v ? sessionStorage.setItem(DRAFT(session.id), v) : sessionStorage.removeItem(DRAFT(session.id)); return v; });
  const edit = (v: string) => change(() => v);
  const box = useRef<HTMLTextAreaElement>(null);
  const [commands, setCommands] = useState<Command[] | undefined>(undefined);
  const [modelList, setModelList] = useState<{ id: string; name: string }[]>([]);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const loadCommands = () => call("GET", `sessions/${session.id}/commands`).then((c: Command[]) => { setCommands(c); return c; }, () => undefined);
  // Two quick Enters both run before a re-render shows the first as sending, so a ref holds them off.
  const inFlight = useRef(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | undefined>(undefined);
  const attach = useAttach(PICTURES(session.id), box, change, (text) => setNote({ text, error: true }));
  const { pictures, setPictures } = attach;
  // A message taken back from the queue goes back in the box, ahead of anything typed since.
  useEvents(`draft:${session.id}`, (back: Back) => {
    attach.restore(back.text, back.images);
    box.current?.focus();
  });
  const send = async (delivery: "next" | "after") => {
    const prompt = text.trim();
    if (!prompt || inFlight.current) return;
    inFlight.current = true;
    setNote(undefined);
    setSending(true);
    const typed = !pictures.length && SLASH.exec(prompt);
    if (typed) {
      const cmd = findCommand(commands ?? (await loadCommands()) ?? [], typed[1]);
      if (cmd) return command(cmd.name, (typed[2] ?? "").trim());
    }
    const images = pictures;
    edit("");
    setPictures(() => []);
    typedHere(session.id);
    const ok = await run(sendingWhile(call("POST", `sessions/${session.id}/send`, { prompt, images, delivery, agentMode: localStorage.getItem("switchyard:agentMode") ?? "autopilot" })));
    if (!ok) dispatch(`draft:${session.id}`, { text: prompt, images });
    inFlight.current = false;
    setSending(false);
  };
  const command = async (name: string, input: string) => {
    inFlight.current = true;
    setSending(true);
    try {
      const r: Ran = await call("POST", `sessions/${session.id}/command`, { name, input, agentMode: localStorage.getItem("switchyard:agentMode") ?? "autopilot" });
      if (r.kind === "closed") return go("/");
      edit(r.prefill ?? "");
      if (said(r)) setNote({ text: said(r), error: !!r.error });
    } catch (e: any) {
      setNote({ text: e.message, error: true });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  // The list loads the first time a slash is typed, and the models with it, for /model's argument.
  const slashed = text.startsWith("/");
  useEffect(() => {
    if (!slashed || commands) return;
    loadCommands();
    models().then(setModelList);
  }, [slashed]);
  const { suggestions, usage } = slashed && commands && dismissed !== text ? suggest(text, commands, modelList) : { suggestions: [] as Suggestion[], usage: undefined };
  const sel = Math.min(pick, suggestions.length - 1);
  const listId = `slash-${session.id}`;
  useEffect(() => { document.getElementById(`${listId}-${sel}`)?.scrollIntoView({ block: "nearest" }); }, [sel, suggestions.length]);
  const choose = (sg: Suggestion, run: boolean) => {
    if (run && sg.command && !sg.command.hint) { if (inFlight.current) return; edit(sg.fill.trim()); return command(sg.command.name, ""); }
    edit(sg.fill);
    setPick(0);
    requestAnimationFrame(() => box.current?.setSelectionRange(sg.fill.length, sg.fill.length));
  };
  // Arrow keys move through the suggestions, Tab completes one, and Enter completes a partial name or
  // runs a whole one. Escape hides them until the text changes.
  const menuKeys = (e: KeyboardEvent): boolean => {
    if (e.key === "Escape" && (suggestions.length || usage)) { setDismissed(text); return true; }
    if (!suggestions.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { setPick((sel + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length); return true; }
    if (e.key === "Tab" && !e.shiftKey) { choose(suggestions[sel], false); return true; }
    const whole = !text.includes(" ") && findCommand(commands!, text.slice(1));
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !whole) { choose(suggestions[sel], true); return true; }
    return false;
  };
  return html`
    <form class="composer" onSubmit=${(e: Event) => { e.preventDefault(); send("next"); }}
      onDragOver=${(e: DragEvent) => e.preventDefault()} onDrop=${attach.onDrop}>
      ${(suggestions.length > 0 || usage) && html`<div class="slash">
        ${usage && html`<p><code>/${usage.name}</code>${usage.hint && html` <span class="hint">${usage.hint}</span>`} <span class="muted">${usage.description}</span>${busy && usage.duringRun === false && html` <span class="error">Can't run while it works</span>`}</p>`}
        ${suggestions.length > 0 && html`<ul id=${listId} role="listbox" aria-label="Slash commands">
          ${suggestions.map((sg, i) => html`<li id=${`${listId}-${i}`} key=${sg.label} role="option" aria-selected=${i === sel}
            onMouseDown=${(e: MouseEvent) => e.preventDefault()} onClick=${() => choose(sg, false)} onMouseMove=${() => i !== sel && setPick(i)}>
            <code>${sg.label}</code>${sg.hint && html` <span class="hint">${sg.hint}</span>`}${sg.tag && html` <span class="tag">${sg.tag}</span>`} <span class="muted">${sg.description}</span></li>`)}
        </ul>`}
      </div>`}
      <label class="hidden" for="message">Message ${session.title}</label>
      <textarea id="message" ref=${box} rows="2" value=${text} placeholder=${busy ? (TOUCH ? "Steer it, or queue for after this run" : "↵ steers it at its next step · ⌃↵ queues for after this run") : `Message ${session.title}`}
        role="combobox" aria-autocomplete="list" aria-expanded=${suggestions.length > 0} aria-controls=${suggestions.length ? listId : undefined}
        aria-activedescendant=${suggestions.length ? `${listId}-${sel}` : undefined}
        onInput=${(e: any) => { edit(e.target.value); setPick(0); }}
        onPaste=${attach.onPaste}
        onKeyDown=${(e: KeyboardEvent) => {
          if (!e.isComposing && menuKeys(e)) { e.preventDefault(); return; }
          if (e.key !== "Enter" || e.shiftKey || e.isComposing || TOUCH) return;
          e.preventDefault();
          send(busy && e.ctrlKey ? "after" : "next");
        }} />
      ${note && html`<p class=${note.error ? "error" : "muted"} role="status">${note.text}</p>`}
      ${attach.shown}
      <div class="send">
        ${attach.button}
        <${ModelPicker} sessionId=${session.id} value=${{ model: session.model, effort: session.effort, context: session.context }} run=${run} />
        ${busy && html`<button type="button" class="small" title="Stop the agent's current run" onClick=${() => run(call("POST", `sessions/${session.id}/abort`))}>Stop</button>`}
        ${busy && html`<button type="button" class="small" disabled=${!text.trim() || sending} onClick=${() => send("after")}>Queue</button>`}
        <button class="primary small" disabled=${!text.trim() || sending}>${busy ? "Steer" : "Send"}</button>
      </div>
    </form>`;
}
