// What the folded rail shows in place of names, and the status rollup the columns share.
export type Status = "parked" | "starting" | "idle" | "running" | "waiting" | "failed" | "recovering";

export const RANK: Record<Status, number> = { waiting: 5, failed: 4, running: 3, starting: 3, recovering: 2, idle: 1, parked: 0 };
export const rollup = (statuses: Status[]): Status => statuses.reduce<Status>((best, s) => (RANK[s] > RANK[best] ? s : best), "parked");

// Two letters that tell efforts apart in the folded rail: the first letters of the first two
// words, or the first two letters of a one-word name.
export function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join("");
  return letters.toUpperCase();
}
