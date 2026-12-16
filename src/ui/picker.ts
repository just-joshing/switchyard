// The button under the message box naming the model, effort and context in use, and the small
// panel it opens to change them.
import { useEffect, useState } from "preact/hooks";
import { html } from "htm/preact";
import { call } from "./api.ts";
import { usePopup } from "./common.ts";
import { keepChoice, modelLabel, models, switchTo, type Choice, type ModelInfo } from "./models.ts";

export function ModelPicker({ sessionId, value, run }: { sessionId: string; value: Choice; run: (p: Promise<unknown>) => Promise<boolean> }) {
  const [list, setList] = useState<ModelInfo[]>([]);
  const [open, setOpen] = useState(false);
  const wrap = usePopup(open, () => setOpen(false));
  useEffect(() => { models().then(setList); }, []);
  const model = list.find((m) => m.id === value.model);
  const pick = (c: Choice) => {
    keepChoice(c);
    run(call("POST", `sessions/${encodeURIComponent(sessionId)}/model`, c));
  };
  const label = modelLabel(value, model);
  const seg = (legend: string, options: [string, string][], current: string, set: (v: string) => void) => html`
    <fieldset><legend>${legend}</legend><span class="seg">
      ${options.map(([v, text]) => html`<button type="button" aria-pressed=${v === current} onClick=${() => set(v)}>${text}</button>`)}
    </span></fieldset>`;
  return html`
    <div class="fold model" ref=${wrap}>
      <button type="button" class="ghost small" aria-haspopup="dialog" aria-expanded=${open} aria-label=${`Model: ${label.full}. Change it`} title=${`${label.full}. Click to change.`}
        onClick=${() => setOpen(!open)}>${label.short} ▾</button>
      ${open && html`<div class="popup up picker" role="dialog" aria-label="Model, effort and context">
        <label for=${`model-${sessionId}`}>Model</label>
        <select id=${`model-${sessionId}`} value=${value.model ?? ""} onChange=${(e: any) => { const m = list.find((x) => x.id === e.target.value); if (m) pick(switchTo(m, value)); }}>
          ${!model && html`<option value="">${list.length ? value.model ?? "Choose a model" : "Loading…"}</option>`}
          ${list.map((m) => html`<option value=${m.id}>${m.name}</option>`)}
        </select>
        ${model && model.efforts.length > 0 && seg("Reasoning effort", model.efforts.map((x) => [x, x]), value.effort ?? "", (effort) => pick({ ...value, effort }))}
        ${model?.longContext && seg("Context", [["", "Standard"], ["long_context", "Long"]], value.context === "long_context" ? "long_context" : "", (context) => pick({ ...value, context: context || undefined }))}
      </div>`}
    </div>`;
}
