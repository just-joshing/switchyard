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

const VERDICT = /(<li>(?:<p>)?Verdict:\s*)(?:<strong>)?(Approve|Comment|Request changes)(?:<\/strong>)?/;

/**
 * A draft review's rendered question with its verdict as a tag, so an approval doesn't read the
 * same as a comment. Runs on sanitized HTML and adds only Switchyard's own markup.
 */
export function markVerdict(html: string): string {
  return html.replace(VERDICT, (_, lead: string, verdict: string) =>
    `${lead}<span class="verdict verdict-${verdict.split(" ")[0].toLowerCase()}">${verdict}</span>`);
}

/** The index of the choice a key picks: 1 to 9 pick the first nine. */
export function choiceForKey(key: string, count: number): number | undefined {
  if (!/^[1-9]$/.test(key)) return undefined;
  const i = Number(key) - 1;
  return i < count ? i : undefined;
}
