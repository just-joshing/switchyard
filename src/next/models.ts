// The model, reasoning effort and context a conversation runs with. A pick also becomes what new
// conversations start with, as /model does in the CLI.
import { call } from "./api.ts";

export interface ModelInfo { id: string; name: string; efforts: string[]; defaultEffort?: string; longContext: boolean }
export interface Choice { model?: string; effort?: string; context?: string }

// The same key today's UI keeps, so a pick in either carries over.
const CHOICE_KEY = "switchyard:choice";

export const keepChoice = (c: Choice) => localStorage.setItem(CHOICE_KEY, JSON.stringify(c));

interface Catalog { models: ModelInfo[]; defaults?: Choice }
let catalog: Promise<Catalog> | undefined;
const load = () => (catalog ??= call("GET", "models").then((r) => r as Catalog, () => { catalog = undefined; return { models: [] }; }));
export const models = () => load().then((c) => c.models);

/**
 * What a new conversation starts with: the last pick, fitted to its model as offered now, or, when
 * nothing was picked or that model is gone, the broker's defaults (SWITCHYARD_MODEL or the CLI's settings).
 */
export function startFrom(c: Catalog, last: Choice): Choice {
  const m = c.models.find((x) => x.id === last.model);
  return m ? switchTo(m, last) : c.defaults ?? {};
}
export const startChoice = () => load().then((c) => startFrom(c, JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "{}")));

/** Mirrors fitEffort in broker/models.ts, so the picker shows what the session will really get. */
export function fitEffort(m: ModelInfo | undefined, wanted?: string): string | undefined {
  if (!m?.efforts.length) return undefined;
  if (wanted && m.efforts.includes(wanted)) return wanted;
  return m.defaultEffort ?? (m.efforts.includes("high") ? "high" : m.efforts[m.efforts.length - 1]);
}

/** Moving to another model keeps the effort if it has it, and long context only if it offers it. */
export const switchTo = (m: ModelInfo, from: Choice): Choice => ({ model: m.id, effort: fitEffort(m, from.effort), context: m.longContext ? from.context : undefined });

/** The button's short label and its full wording. */
export function modelLabel(c: Choice, m?: ModelInfo): { short: string; full: string } {
  const name = m?.name ?? c.model;
  const long = c.context === "long_context";
  return {
    short: [name?.replace(/^Claude /, "") ?? "Model", c.effort, long && "long"].filter(Boolean).join(" · "),
    full: [name ?? "The CLI's default model", c.effort && `${c.effort} effort`, long ? "long context" : "standard context"].filter(Boolean).join(", "),
  };
}
