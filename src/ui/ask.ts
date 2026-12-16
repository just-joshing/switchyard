// How a question card shows the agent's choices and which key picks each one.
const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** A choice's label without a trailing "(Recommended)", and whether it had one. */
export function choiceLabel(choice: string): { label: string; recommended: boolean } {
  const label = choice.replace(RECOMMENDED, "");
  return label && label !== choice ? { label, recommended: true } : { label: choice, recommended: false };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "A: …", "A. …", "(A) …", "A - …", "Option A: …", each followed by the rest of the label.
const marker = (id: string) =>
  new RegExp(`^(?:[Oo]ption |[Cc]hoice )?(?:\\(${escape(id)}\\)|${escape(id)}(?=[\\s:.)\\-–—]))[:.)]?\\s*(?:[-–—]\\s*)?`);

/**
 * Labels without the "A:" or "1." an agent wrote in front of each one, since the key or the card's
 * id already shows it. Only strips when every label carries its own marker, in order, so a choice
 * that merely starts with "A " keeps it. `ids` are a Choices board's option ids; without them the
 * markers must run A, B, C… or 1, 2, 3….
 */
export function unmarked(labels: string[], ids?: string[]): string[] {
  const seq = (from: number) => labels.map((_, i) => String.fromCharCode(from + i));
  const tries = ids ? [ids] : labels.length > 1 ? [seq(65), seq(97), labels.map((_, i) => String(i + 1))] : [];
  for (const t of tries) {
    const out = labels.map((l, i) => {
      const m = l.match(marker(t[i]));
      return m && l.slice(m[0].length).trim() ? l.slice(m[0].length) : undefined;
    });
    if (out.every((x) => x !== undefined)) return out as string[];
  }
  return labels;
}
