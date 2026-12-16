// 1Password values a command on the Mac waits for (broker/secret-requests.ts), as cards over the page.
// They show only away from the Mac, since there 1Password's own Touch ID prompt comes up instead. The
// value goes in a request body only: it never enters the page's state, and the field is cleared
// before the request leaves, so nothing keeps a copy.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { call } from "./common.ts";
import { useBroker, type SecretRequest } from "./state.ts";

const ON_MAC = ["127.0.0.1", "localhost"].includes(location.hostname);

export function SecretCards() {
  const { secrets } = useBroker();
  if (ON_MAC || !secrets.length) return null;
  return html`<div class="secret-cards">${secrets.map((r) => html`<${SecretCard} key=${r.id} request=${r} />`)}</div>`;
}

function SecretCard({ request: r }: { request: SecretRequest }) {
  const field = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, Math.round((r.expiresAt - now) / 1000));
  const [vault, item, ...rest] = r.ref.slice("op://".length).split("/");
  const names = r.label ?? { vault, item, field: rest.join(" › ") };
  const send = () => {
    const value = field.current?.value ?? "";
    if (!value) return setError("Fill in the value first");
    field.current!.value = "";
    setBusy(true);
    setError("");
    call("POST", `secret-requests/${encodeURIComponent(r.id)}`, { ref: r.ref, value }).catch((e) => { setError(e.message); setBusy(false); });
  };
  const decline = () => call("DELETE", `secret-requests/${encodeURIComponent(r.id)}`).catch((e) => setError(e.message));
  const id = `secret-${r.id}`;
  return html`
    <section class="secret" aria-labelledby=${`${id}-title`}>
      <h2 id=${`${id}-title`}>1Password value wanted</h2>
      <p><b>${r.title}</b> asks for ${names.vault} › ${names.item} › ${names.field}</p>
      <label for=${id}>${r.label ? r.label.field : rest.at(-1)} of ${names.item}</label>
      <input id=${id} ref=${field} type="password" name="password" autocomplete="current-password" autocapitalize="off" spellcheck=${false} disabled=${busy}
        onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); send(); } }} />
      ${error && html`<p class="error" role="alert">${error}</p>`}
      <div class="acts">
        <span class="muted">${left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left` : "expired"}</span>
        <button type="button" class="ghost small" onClick=${decline}>Decline</button>
        <button type="button" class="primary small" disabled=${busy} onClick=${send}>${busy ? "Sending…" : "Send value"}</button>
      </div>
    </section>`;
}
