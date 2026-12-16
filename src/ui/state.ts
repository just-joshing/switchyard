// What the broker's event stream says besides conversations: automations, its settings, whether quiet
// hours are on now, 1Password values a command waits for, and what the footer's status shows. Kept here, outside any screen, so a
// screen opened later starts from the latest.
import { useEffect, useState } from "preact/hooks";
import type { Notice } from "./notices.ts";

export interface QuietHours { on: boolean; start: string; end: string; weekends: boolean }
export interface BrokerSettings { keepAwake: boolean; checkBack: boolean; memoryGate: boolean; freshContext: boolean; cleanUpWorktrees: boolean; pullUpdates: boolean; notifications: boolean; quietHours: QuietHours }
export interface AutomationRun { sessionId?: string; at: string; reason: string; error?: string; item?: string }
/** An automation as the broker's Automations view() describes it. */
export interface Automation {
  id: string; name: string; file: string; trigger: string; kind: string; prompt: string; error?: string; effort: string; paused: boolean;
  nextRunAt?: string; checkedAt?: string; problem?: string; skipped?: string; retryAt?: string; starting: boolean; blocking?: string;
  limitReached?: string; goesAhead?: boolean; runs: AutomationRun[];
}
export interface SecretRequest { id: string; ref: string; sessionId?: string; label?: { vault: string; item: string; field: string }; title: string; expiresAt: number }

export interface Resources { level: number; availablePct: number; usedMB: number; totalMB: number; ok: boolean; ownMB: number; other: { count: number; mb: number }; biggest?: { name: string; pid: number; mb: number }; queued: string[] }
export interface Restart { reason: string; waitingFor: string[] }
export interface LocalServer { id: string; name: string; url: string; session?: string; detail?: string; up: boolean }

export interface Broker {
  automations: Automation[]; settings?: BrokerSettings; quietNow: boolean; secrets: SecretRequest[];
  resources?: Resources; restart?: Restart; notices: Notice[]; servers: LocalServer[];
  /**
   * The UI files' version and broker commit this page loaded with, and the newest the broker has
   * when either differs: a broker back on newer code may serve newer files.
   */
  ui?: string; commit?: string; newerUi?: string;
}

let now: Broker = { automations: [], quietNow: false, secrets: [], notices: [], servers: [] };
const watchers = new Set<() => void>();

/** Takes in one message from the event stream; anything that isn't about these is ignored. */
export function take(m: any) {
  const was = now;
  if (m.type === "snapshot") {
    const ui = now.ui ?? m.ui, commit = now.commit ?? m.commit;
    const newer = (m.ui && m.ui !== ui) || (m.commit && m.commit !== commit) ? `${m.ui}:${m.commit}` : undefined;
    now = { automations: m.automations ?? [], settings: m.settings, quietNow: !!m.quietHours, secrets: m.secretRequests ?? [],
      resources: m.resources, restart: m.restart, notices: m.notices ?? [], servers: m.servers ?? [], ui, commit, newerUi: newer };
  }
  if (m.type === "resources") now = { ...now, resources: m.resources };
  if (m.type === "restart") now = { ...now, restart: { reason: m.reason, waitingFor: m.waitingFor } };
  if (m.type === "notices") now = { ...now, notices: m.notices };
  if (m.type === "servers") now = { ...now, servers: m.servers };
  if (m.type === "ui" && m.version !== now.ui) now = { ...now, newerUi: m.version };
  if (m.type === "automations") now = { ...now, automations: m.automations };
  if (m.type === "settings") now = { ...now, settings: m.settings };
  if (m.type === "quiet-hours") now = { ...now, quietNow: !!m.quiet };
  if (m.type === "secret-requests") now = { ...now, secrets: m.open };
  if (now !== was) watchers.forEach((f) => f());
}

/** What the stream has said so far, for code outside a component. */
export const current = () => now;

export function useBroker(): Broker {
  const [, redraw] = useState(0);
  useEffect(() => {
    const f = () => redraw((n) => n + 1);
    watchers.add(f);
    return () => { watchers.delete(f); };
  }, []);
  return now;
}
