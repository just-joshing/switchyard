// Switchyard's own confirm, drawn in the page. Native confirm(), prompt() and alert()
// open a separate OS window from an Edge app window, which can land behind it or on another
// AeroSpace workspace, so the UI never uses them (docs/design.md, "Windows and Aerospace").
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";

const secretCardStops = () => [...document.querySelectorAll<HTMLElement>(".secret-cards input:not(:disabled), .secret-cards button:not(:disabled)")];
const inSecretCard = () => !!(document.activeElement as HTMLElement | null)?.closest(".secret-cards");

/**
 * A modal box over a scrim. It focuses its primary button when it opens, cancels on Escape or a
 * click outside, keeps Tab inside, and gives focus back to whatever had it when it closes.
 */
function DialogBox({ titleId, className, onCancel, children }: { titleId: string; className?: string; onCancel: () => void; children: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button.primary")?.focus();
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

interface Ask { id: number; title: string; text?: string; ok?: string; cancel?: string | null; done: (answer: boolean) => void }

let open: (a: Omit<Ask, "id">) => void = () => {};
let asked = 0;

/** Asks a yes-or-no question; true when the user presses `ok`. With `cancel: null` it only tells. */
export const askOk = (a: { title: string; text?: string; ok?: string; cancel?: string | null }) =>
  new Promise<boolean>((done) => open({ ...a, done }));

/** Draws the questions askOk asks, one at a time. Mount it once. */
export function Dialogs() {
  const [queue, setQueue] = useState<Ask[]>([]);
  open = (a) => setQueue((q) => [...q, { ...a, id: ++asked }]);
  const a = queue[0];
  if (!a) return null;
  const finish = (answer: boolean) => { setQueue((q) => q.slice(1)); a.done(answer); };
  return html`<${AskBox} key=${a.id} a=${a} finish=${finish} />`;
}

function AskBox({ a, finish }: { a: Ask; finish: (answer: boolean) => void }) {
  const submit = (e: Event) => { e.preventDefault(); finish(true); };
  return html`
    <${DialogBox} titleId="ask-title" className="ask" onCancel=${() => finish(false)}>
      <form onSubmit=${submit}>
        <header><h2 id="ask-title">${a.title}</h2></header>
        ${a.text && html`<p class="muted ask-text">${a.text}</p>`}
        <div class="actions">
          ${a.cancel !== null && html`<button type="button" onClick=${() => finish(false)}>${a.cancel ?? "Cancel"}</button>`}
          <button type="submit" class="primary">${a.ok ?? "OK"}</button>
        </div>
      </form>
    <//>`;
}
