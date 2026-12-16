// A GitHub PR or issue link written as its bare address shows as the title and state of what it names.

export interface RefInfo { url: string; kind: "issue" | "pr"; repo: string; number: number; title?: string; state?: string; draft?: boolean }
export type RefState = "open" | "draft" | "merged" | "closed" | "done";

const CANONICAL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+\/?$/;

/**
 * The address to look up when a link is a bare PR or issue address. A link with its own words, or
 * one to a comment, a file or a commit, stays as written.
 */
export function bareRef(href: string, text: string): string | undefined {
  const url = href.replace(/\/$/, "");
  const t = text.trim().replace(/\/$/, "");
  return CANONICAL.test(href) && t === url ? url : undefined;
}

/** GitHub's colours: a closed issue is done, while a closed PR was never merged. */
export function refState(r: Pick<RefInfo, "kind" | "state" | "draft">): RefState {
  if (r.state === "MERGED") return "merged";
  if (r.state === "CLOSED") return r.kind === "issue" ? "done" : "closed";
  return r.draft ? "draft" : "open";
}

const GLYPH: Record<"pr" | "issue", string> = {
  pr: '<circle cx="4" cy="3.5" r="1.75"/><circle cx="4" cy="12.5" r="1.75"/><circle cx="12" cy="12.5" r="1.75"/><path d="M4 5.25v5.5M12 10.75V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6"/>',
  issue: '<circle cx="8" cy="8" r="6.25"/><circle cx="8" cy="8" r="1.25" fill="currentColor"/>',
};

/** The link's (or choice's) new contents: a state-coloured glyph, the title, then owner/repo#number. */
export function fillRef(a: HTMLElement, r: RefInfo & { title: string }) {
  const state = refState(r);
  a.classList.add("ref", `ref-${state}`);
  a.title = `${r.repo}#${r.number}, ${state}`;
  const icon = document.createElement("span");
  icon.className = "ref-icon";
  icon.innerHTML = `<svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${GLYPH[r.kind]}</svg>`;
  const id = document.createElement("span");
  id.className = "ref-id";
  id.textContent = `${r.repo}#${r.number}`;
  a.replaceChildren(icon, document.createTextNode(r.title), " ", id);
}
