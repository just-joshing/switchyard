// The Settings screen: this browser's look, and the broker's own switches.
import { useEffect, useState } from "preact/hooks";
import { html } from "htm/preact";
import { call } from "./common.ts";
import { useBroker, type BrokerSettings, type QuietHours } from "./state.ts";

// ui/theme.js reads the theme from here too.
const THEME_KEY = "switchyard:theme";
// Reduce Motion trades movement for fading; this keeps the full animation for people who turned it on
// for speed rather than comfort.
const MOTION_KEY = "switchyard:motion";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
document.documentElement.classList.toggle("motion", localStorage.getItem(MOTION_KEY) === "full");

const THEME_RULE = /^(?::root,\s*)?\[data-theme="([\w-]+)"\]$/;
// The themes theme.css holds, built-in and your own (broker/themes.ts), each named by its --theme-name.
// Night yard and Daylight come first, since Match macOS switches between them.
function themes(): [id: string, label: string][] {
  const found = new Map<string, string>();
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSImportRule && rule.styleSheet) walk(rule.styleSheet.cssRules);
      if (!(rule instanceof CSSStyleRule)) continue;
      const id = THEME_RULE.exec(rule.selectorText)?.[1];
      if (!id) continue;
      const name = rule.style.getPropertyValue("--theme-name").trim().replace(/^(["'])(.*)\1$/, "$2");
      if (name || !found.has(id)) found.set(id, name || id);
    }
  };
  for (const sheet of document.styleSheets) {
    try { walk(sheet.cssRules); } catch { /* another origin's sheet can't be read */ }
  }
  const first = ["night", "daylight"].filter((id) => found.has(id));
  return [["system", "Match macOS"], ...[...first, ...[...found.keys()].filter((id) => !first.includes(id))].map((id): [string, string] => [id, found.get(id)!])];
}

/** An On/Off pair that says which is on. */
function Switch({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return html`<span class="seg" role="group" aria-label=${label}>
    <button type="button" aria-pressed=${on} disabled=${disabled} onClick=${() => !on && onChange(true)}>On</button>
    <button type="button" aria-pressed=${!on} disabled=${disabled} onClick=${() => on && onChange(false)}>Off</button>
  </span>`;
}

function Row({ title, children, control }: { title: unknown; children?: unknown; control: unknown }) {
  return html`<div class="setting"><div><h3>${title}</h3>${children}</div>${control}</div>`;
}

export function Settings() {
  const { settings, quietNow } = useBroker();
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(localStorage.getItem(THEME_KEY) ?? "system");
  const [motion, setMotion] = useState(localStorage.getItem(MOTION_KEY) === "full");
  const [reduce, setReduce] = useState(reducedMotion.matches);
  useEffect(() => {
    const change = () => setReduce(reducedMotion.matches);
    reducedMotion.addEventListener("change", change);
    return () => reducedMotion.removeEventListener("change", change);
  }, []);

  const save = (patch: Partial<Omit<BrokerSettings, "quietHours">> & { quietHours?: Partial<QuietHours> }) => {
    setError("");
    return call("PATCH", "settings", patch).catch((e) => setError(`Didn't save: ${e.message}`));
  };
  const pickTheme = (id: string) => {
    setTheme(id);
    id === "system" ? localStorage.removeItem(THEME_KEY) : localStorage.setItem(THEME_KEY, id);
    (window as any).switchyardTheme?.();
  };
  const setFull = (on: boolean) => {
    setMotion(on);
    on ? localStorage.setItem(MOTION_KEY, "full") : localStorage.removeItem(MOTION_KEY);
    document.documentElement.classList.toggle("motion", on);
  };
  const light = matchMedia("(prefers-color-scheme: light)").matches;
  const quiet = settings?.quietHours;

  return html`
    <main class="screen settings" aria-labelledby="settings-title">
      <a class="back" href="/">← Conversations</a>
      <h1 id="settings-title">Settings</h1>
      ${error && html`<p class="error" role="alert">${error}</p>`}

      <h2>This browser</h2>
      <fieldset class="themes">
        <legend>Theme</legend>
        ${themes().map(([id, label]) => html`
          <button type="button" class="theme" aria-pressed=${theme === id} data-theme=${id === "system" ? (light ? "daylight" : "night") : id} onClick=${() => pickTheme(id)}>
            <span class="swatch" aria-hidden="true"><i></i><i></i><i></i></span>${label}
          </button>`)}
      </fieldset>
      <${Row} title="Animation" control=${html`<span class="seg" role="group" aria-label="Animation">
        <button type="button" aria-pressed=${!motion} onClick=${() => setFull(false)}>Follow macOS</button>
        <button type="button" aria-pressed=${motion} onClick=${() => setFull(true)}>Always animate</button></span>`}>
        <p class="muted">${reduce ? "Reduce Motion is on in macOS, so following it stops spinners and pulses." : "Reduce Motion is off in macOS, so both choices animate fully."}</p>
      <//>

      <h2>Switchyard</h2>
      ${!settings ? html`<p class="note" role="status">Loading…</p>` : html`
        <${Row} title=${html`Quiet hours${quiet!.on && quietNow ? html` <span class="tag">Quiet now</span>` : ""}`} control=${html`<${Switch} label="Quiet hours" on=${quiet!.on} onChange=${(on: boolean) => save({ quietHours: { on } })} />`}>
          <p class="muted">Sketchybar doesn't turn amber for a question, unless it's from a conversation you wrote to in the last 10 minutes.</p>
          ${quiet!.on && html`<div class="quiet-times">
            <${TimeField} label="From" value=${quiet!.start} onSave=${(start: string) => save({ quietHours: { start } })} />
            <${TimeField} label="to" value=${quiet!.end} onSave=${(end: string) => save({ quietHours: { end } })} />
            <label><input type="checkbox" checked=${quiet!.weekends} onChange=${(e: any) => save({ quietHours: { weekends: e.target.checked } })} /> All weekend</label>
          </div>`}
        <//>
        <${Row} title="Wait for memory" control=${html`<${Switch} label="Wait for memory" on=${settings.memoryGate} onChange=${(on: boolean) => save({ memoryGate: on })} />`}>
          <p class="muted">New and resumed sessions queue while the Mac is short of memory, and start one at a time once there's room. Nothing already running is stopped. Off, they start at once.</p>
        <//>
        <${Row} title="Keep the Mac awake" control=${html`<${Switch} label="Keep the Mac awake" on=${settings.keepAwake} onChange=${(on: boolean) => save({ keepAwake: on })} />`}>
          <p class="muted">While anything works, and for 5 minutes after. The display can still sleep.</p>
        <//>
        <${Row} title="Keep Claude's cache warm" control=${html`<${Switch} label="Keep Claude's cache warm" on=${settings.checkBack} onChange=${(on: boolean) => save({ checkBack: on })} />`}>
          <p class="muted">While a session on a Claude model waits on its own background command or sub-agent, check back every 4 minutes, for up to an hour, so its 5-minute prompt cache doesn't lapse.</p>
        <//>
        <${Row} title="Start long conversations fresh" control=${html`<${Switch} label="Start long conversations fresh" on=${settings.freshContext} onChange=${(on: boolean) => save({ freshContext: on })} />`}>
          <p class="muted">Once a conversation's context gets heavy, it writes a handover between turns and carries on in a fresh context, with its goal, decisions, helpers and what it made passed on. It stays the same conversation, and its earlier messages stay readable.</p>
        <//>
        <${Row} title="Pull updates" control=${html`<${Switch} label="Pull updates" on=${settings.pullUpdates} onChange=${(on: boolean) => save({ pullUpdates: on })} />`}>
          <p class="muted">Every hour, fast-forward Switchyard's clone to its upstream and restart onto the new code. Off, it runs whatever you pull yourself.</p>
        <//>
        <${Row} title="Clean up worktrees" control=${html`<${Switch} label="Clean up worktrees" on=${settings.cleanUpWorktrees} onChange=${(on: boolean) => save({ cleanUpWorktrees: on })} />`}>
          <p class="muted">Once every PR from a conversation's worktree is merged or closed and it has no uncommitted changes or commits past its PR, remove the worktree and its local branch.</p>
        <//>
        <${Row} title="Desktop notifications" control=${html`<${Switch} label="Desktop notifications" on=${settings.notifications} onChange=${(on: boolean) => save({ notifications: on })} />`}>
          <p class="muted">Let Copilot show macOS notifications when a session finishes or asks something. Off, what needs you shows in the list and in Sketchybar. Takes effect when the runtime next starts.</p>
        <//>`}
    </main>`;
}

// Saves once you leave the field or press Enter, not as each part of the time is typed, which Edge
// reports as a change of its own.
function TimeField({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => { if (draft && draft !== value) onSave(draft); };
  return html`<label>${label} <input type="time" required value=${draft} onInput=${(e: any) => setDraft(e.target.value)} onBlur=${save} onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter") save(); }} /></label>`;
}
