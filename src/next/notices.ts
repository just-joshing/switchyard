// A notice's or item add-on's list of things to go through: each item with its before and after
// rows and its buttons, which run the script behind it. README, "Notices" and "Add-ons", has the format.
import { useState } from "preact/hooks";
import { html } from "htm/preact";
import { askOk } from "../ui/dialog.ts";

export interface NoticeAction { id: string; label: string; tone?: "primary" | "danger"; confirm?: string; busy?: string; selected?: boolean }
type Cell = string | { image: string };
export interface NoticeItem { id: string; title: string; detail?: string; url?: string; rows?: { label: string; before?: Cell; after?: Cell }[]; actions?: NoticeAction[] }
export interface Notice { severity: "error" | "warning" | "info"; title: string; detail?: string; url?: string; source: string; columns?: [string, string]; items?: NoticeItem[]; actions?: NoticeAction[] }

/** What a click runs: the action, and the item it's for, or the ticked items for a page button with `selected`. */
export type Act = (action: string, target?: string | string[]) => Promise<{ message?: string }>;

const DONE_MS = 2000;
export const actBody = (target?: string | string[]) => (typeof target === "string" ? { item: target } : target ? { items: target } : {});

/** The page buttons with `selected` that an item can be ticked for: those it has a button for too. */
export const tickableFor = (notice: Notice, item: NoticeItem) => (notice.actions ?? []).filter((a) => a.selected && item.actions?.some((b) => b.id === a.id));

export function NoticeItems({ notice, act, image }: { notice: Notice; act: Act; image: (name: string) => string }) {
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [said, setSaid] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  // A handled item stays where it was with a tick and its message for DONE_MS, even once the list drops it.
  const [done, setDone] = useState<Record<string, { item: NoticeItem; at: number; message: string }>>({});
  const items = notice.items ?? [];
  const live = new Set(items.map((i) => i.id));
  const picked = ticked.filter((id) => live.has(id) && !(id in busy) && !(id in done));
  const bulk = (notice.actions ?? []).filter((a) => a.selected);
  // A page button runs only on the ticked items that have a button with its id.
  const pickedFor = (a: NoticeAction) => picked.filter((id) => items.find((i) => i.id === id)?.actions?.some((b) => b.id === a.id));

  const press = async (a: NoticeAction, item?: NoticeItem) => {
    const ids = item ? [item.id] : a.selected ? pickedFor(a) : [];
    if (a.selected && !item && !ids.length) return;
    const keys = item ? [item.id] : a.selected ? [...ids, ""] : [""];
    const title = a.selected && !item ? `${a.confirm} (${ids.length} item${ids.length === 1 ? "" : "s"})` : a.confirm;
    if (a.confirm && !(await askOk({ title: title!, ok: a.label }))) return;
    setBusy((b) => ({ ...b, ...Object.fromEntries(keys.map((k) => [k, a.id])) }));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))));
    try {
      const r = await act(a.id, item ? item.id : a.selected ? ids : undefined);
      const message = r.message ?? `${a.label}: done`;
      if (!item) setSaid(message);
      const at = Object.fromEntries(items.map((i, n) => [i.id, n]));
      const handled = ids.flatMap((id) => { const it = items.find((i) => i.id === id); return it ? [[id, { item: it, at: at[id], message: item ? message : "Done" }] as const] : []; });
      setDone((d) => ({ ...d, ...Object.fromEntries(handled) }));
      setTicked((t) => t.filter((id) => !ids.includes(id)));
      setTimeout(() => setDone((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !ids.includes(id)))), DONE_MS);
    } catch (e: any) {
      setErrors((x) => ({ ...x, [item?.id ?? ""]: e.message }));
    } finally {
      setBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !keys.includes(k))));
    }
  };
  const label = (a: NoticeAction, key: string) => busy[key] === a.id ? `${a.busy ?? a.label}…` : a.selected && !key && pickedFor(a).length ? `${a.label} (${pickedFor(a).length})` : a.label;
  const buttons = (list: NoticeAction[] | undefined, item?: NoticeItem) => {
    const key = item?.id ?? "";
    if (item && key in done) return html`<div class="acts"><span class="good" role="status">✓ ${done[key].message}</span></div>`;
    if (!list?.length) return null;
    return html`<div class="acts">
      ${list.map((a) => html`<button type="button" class=${`small${a.tone === "primary" ? " primary" : ""}${a.tone === "danger" ? " danger" : ""}`}
        disabled=${key in busy || (a.selected && !item && !pickedFor(a).length)} onClick=${() => press(a, item)}>${label(a, key)}</button>`)}
      ${errors[key] && html`<span class="error" role="alert">${errors[key]}</span>`}
    </div>`;
  };
  const cell = (c: Cell | undefined, alt: string) => c === undefined ? html`<span class="muted">—</span>`
    : typeof c === "string" ? c : html`<a href=${image(c.image)} target="_blank"><img src=${image(c.image)} alt=${alt} loading="lazy" /></a>`;

  const shown = [...items];
  for (const [id, d] of Object.entries(done).sort((x, y) => x[1].at - y[1].at)) if (!live.has(id)) shown.splice(Math.min(d.at, shown.length), 0, d.item);
  const choosable = items.filter((i) => tickableFor(notice, i).length && !(i.id in busy) && !(i.id in done));
  const [before, after] = notice.columns ?? ["Before", "After"];
  return html`
    <div class="items">
      ${notice.detail && html`<p class="muted">${notice.detail}</p>`}
      ${buttons((notice.actions ?? []).filter((a) => !a.selected))}
      ${bulk.length > 0 && (choosable.length > 0 || "" in busy || errors[""]) && html`<div class="acts">
        <label class="check"><input type="checkbox" checked=${choosable.every((i) => picked.includes(i.id))}
          onChange=${(e: any) => setTicked(e.target.checked ? choosable.map((i) => i.id) : [])} /> All ${choosable.length}</label>
        ${bulk.map((a) => html`<button type="button" class=${`small${a.tone === "primary" ? " primary" : ""}`} disabled=${"" in busy || !pickedFor(a).length} onClick=${() => press(a)}>${label(a, "")}</button>`)}
        ${errors[""] && html`<span class="error" role="alert">${errors[""]}</span>`}
      </div>`}
      <p class="muted" role="status">${said}</p>
      ${shown.map((item) => html`
        <article key=${item.id} aria-busy=${item.id in busy}>
          <h3>
            ${tickableFor(notice, item).length > 0 && !(item.id in done) && html`<input type="checkbox" aria-label=${`Tick ${item.title}`} disabled=${item.id in busy}
              checked=${picked.includes(item.id)} onChange=${(e: any) => setTicked((t) => e.target.checked ? [...t, item.id] : t.filter((x) => x !== item.id))} />`}
            ${item.url ? html`<a href=${item.url} target="_blank" rel="noopener noreferrer">${item.title}</a>` : item.title}
          </h3>
          ${item.detail && html`<p class="muted">${item.detail}</p>`}
          ${!!item.rows?.length && html`<div class="rows"><table>
            <thead><tr><td></td><th scope="col">${before}</th><th scope="col">${after}</th></tr></thead>
            <tbody>${item.rows.map((r) => html`<tr><th scope="row">${r.label}</th><td>${cell(r.before, `${item.title} ${r.label}, ${before}`)}</td><td>${cell(r.after, `${item.title} ${r.label}, ${after}`)}</td></tr>`)}</tbody>
          </table></div>`}
          ${buttons(item.actions, item)}
        </article>`)}
      ${!shown.length && html`<p class="note">Nothing left to go through.</p>`}
    </div>`;
}
