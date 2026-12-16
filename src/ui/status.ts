// What the footer's status button says about the Mac's memory, a restart waiting on busy
// conversations, and an update this window hasn't loaded.
import type { Resources, Restart } from "./state.ts";

const gb = (mb: number) => `${Math.round(mb / 1024)}`;

/** Tight once the Mac is under pressure, nearly out, or holding sessions back for memory. */
export const tight = (r?: Resources) => !!r?.totalMB && (r.level >= 4 || r.availablePct < 15 || !r.ok || r.queued.length > 0);

export function restartLine(restart: Restart | undefined, asking: number): string | undefined {
  if (!restart) return undefined;
  const n = restart.waitingFor.length;
  const what = restart.reason === "/restart" || restart.reason === "restart requested" ? "Restart queued" : `${restart.reason} ready`;
  return `${what}: restarts when ${n} busy conversation${n === 1 ? "" : "s"} finish${n === 1 ? "es" : ""}${asking ? ` · ${asking} need${asking === 1 ? "s" : ""} your answer` : ""}`;
}

/**
 * The button's tone and short label, and what it says in full. A restart held up by a question,
 * or an update to load, takes the memory figure's place.
 */
export function chip(r: Resources | undefined, restart: Restart | undefined, asking: number, update: boolean): { tone: "good" | "warn" | "bad"; label: string; said: string } {
  const held = !!restart && asking > 0;
  const bad = !!r?.totalMB && (r.level >= 4 || r.availablePct < 15);
  const memory = r?.totalMB ? `${gb(r.usedMB)}/${gb(r.totalMB)} GB` : "";
  return {
    tone: bad ? "bad" : tight(r) || held ? "warn" : "good",
    label: held ? "Restart waits" : update ? "Update" : memory,
    said: [memory && `Mac memory ${memory} in use`, tight(r) && "memory is tight", restartLine(restart, asking), update && "an update is ready"].filter(Boolean).join(", ") || "nothing to report",
  };
}
