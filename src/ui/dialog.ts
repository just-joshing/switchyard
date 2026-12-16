// Switchyard's own confirm and prompt, drawn in the page. Native confirm(), prompt() and alert()
// open a separate OS window from an Edge app window, which can land behind it or on another
// AeroSpace workspace, so the UI never uses them (docs/design.md, "Windows and Aerospace").
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";

export const secretCardStops = () => [...document.querySelectorAll<HTMLElement>(".secret-cards input:not(:disabled), .secret-cards button:not(:disabled)")];
export const inSecretCard = () => !!(document.activeElement as HTMLElement | null)?.closest(".secret-cards");

/**
 * A modal box over a scrim. It focuses `focus` (the primary button by default) when it opens,
 * cancels on Escape or a click outside, keeps Tab inside, and gives focus back to `opener`, or to
 * whatever had it when it opened, when it closes.
 */
export function DialogBox({ titleId, className, focus = "button.primary", opener, onCancel, children }: { titleId: string; className?: string; focus?: string; opener?: HTMLElement | null; onCancel: () => void; children: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const back = opener ?? document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>(focus)?.focus();
    const keys = (e: KeyboardEvent) => {
      if (inSecretCard()) { if (e.key !== "Tab") return; }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel.current(); }
      if (e.key !== "Tab" || !box.current) return;
      // A secret card shows above the dialog, so Tab goes round both.
      const stops = [...secretCardStops(), ...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input, textarea")];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next = at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length;
      e.preventDefault();
      stops[next]?.focus();
    };
    document.addEventListener("keydown", keys, true);
    return () => { document.removeEventListener("keydown", keys, true); if (back?.isConnected) back.focus(); };
  }, []);
  return html`
    <div class="overlay" onClick=${() => cancel.current()}>
      <div ref=${box} role="dialog" aria-modal="true" aria-labelledby=${titleId} class=${`settings dialog ${className ?? ""}`} onClick=${(e: Event) => e.stopPropagation()}>
        ${children}
      </div>
    </div>`;
}

interface Ask { id: number; kind: "ok" | "text"; title: string; text?: string; ok?: string; cancel?: string | null; value?: string; label?: string; done: (answer: boolean | string | null) => void }

let open: (a: Omit<Ask, "id">) => void = () => {};
let asked = 0;
let tellNote: (text: string) => void = () => {};

/** Asks a yes-or-no question; true when the user presses `ok`. With `cancel: null` it only tells. */
export const askOk = (a: { title: string; text?: string; ok?: string; cancel?: string | null }) =>
  new Promise<boolean>((done) => open({ kind: "ok", ...a, done: (r) => done(r === true) }));

/** Asks for a line of text, starting from `value`; null when the user cancels or leaves it blank. */
export const askText = (a: { title: string; value?: string; label?: string; ok?: string }) =>
  new Promise<string | null>((done) => open({ kind: "text", ...a, done: (r) => done(typeof r === "string" && r.trim() ? r.trim() : null) }));

/** Shows a short notice at the top of the page that doesn't need answering. */
export const tell = (text: string) => tellNote(text);

/** Draws the questions askOk and askText ask, one at a time. Mount it once, with the page's notice setter. */
export function Dialogs({ onNote }: { onNote: (text: string) => void }) {
  const [queue, setQueue] = useState<Ask[]>([]);
  tellNote = onNote;
  open = (a) => setQueue((q) => [...q, { ...a, id: ++asked }]);
  const a = queue[0];
  if (!a) return null;
  const finish = (answer: boolean | string | null) => { setQueue((q) => q.slice(1)); a.done(answer); };
  return html`<${AskBox} key=${a.id} a=${a} finish=${finish} />`;
}

function AskBox({ a, finish }: { a: Ask; finish: (answer: boolean | string | null) => void }) {
  const [value, setValue] = useState(a.value ?? "");
  const cancel = () => finish(a.kind === "text" ? null : false);
  const submit = (e: Event) => { e.preventDefault(); finish(a.kind === "text" ? value : true); };
  return html`
    <${DialogBox} titleId="ask-title" className="ask" focus=${a.kind === "text" ? "input" : "button.primary"} onCancel=${cancel}>
      <form onSubmit=${submit}>
        <header><h2 id="ask-title">${a.title}</h2></header>
        ${a.text && html`<p class="muted ask-text">${a.text}</p>`}
        ${a.kind === "text" && html`<input aria-label=${a.label ?? a.title} value=${value} onInput=${(e: any) => setValue(e.target.value)} onFocus=${(e: any) => e.target.select()} />`}
        <div class="actions">
          ${a.cancel !== null && html`<button type="button" onClick=${cancel}>${a.cancel ?? "Cancel"}</button>`}
          <button type="submit" class="primary">${a.ok ?? "OK"}</button>
        </div>
      </form>
    <//>`;
}
