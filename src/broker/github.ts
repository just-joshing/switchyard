// Issue and PR details for efforts, read through the `gh` CLI with the user's login.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface LinkInfo {
  url: string;
  kind: "issue" | "pr" | "other";
  repo?: string;
  number?: number;
  title?: string;
  state?: string;
  draft?: boolean;
  checks?: "passing" | "failing" | "pending" | "none";
  review?: string;
  mergeable?: string;
  /** For a PR: whether the signed-in `gh` user opened it. */
  mine?: boolean;
  /** What should happen next, in a few words. */
  next?: string;
  /** True when nothing more is needed (merged or closed). */
  done?: boolean;
  error?: string;
}

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; info: LinkInfo & { body?: string } }>();

export function parse(url: string): { repo: string; kind: "issue" | "pr"; number: number } | undefined {
  const m = url.match(/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/);
  return m ? { repo: m[1], kind: m[2] === "pull" ? "pr" : "issue", number: Number(m[3]) } : undefined;
}

export async function describe(url: string, fresh = false): Promise<LinkInfo & { body?: string }> {
  const hit = cache.get(url);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.info;
  const p = parse(url);
  if (!p) return { url, kind: "other" };
  let info: LinkInfo & { body?: string };
  const canonical = `https://github.com/${p.repo}/${p.kind === "pr" ? "pull" : "issues"}/${p.number}`;
  try {
    if (p.kind === "pr") {
      const [{ stdout }, me] = await Promise.all([
        run("gh", ["pr", "view", canonical, "--json", "title,body,state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup,author"], { timeout: 20_000, maxBuffer: 16 << 20 }),
        viewer(),
      ]);
      const d = JSON.parse(stdout);
      info = { url, kind: "pr", repo: p.repo, number: p.number, title: d.title, body: d.body, state: d.state, draft: d.isDraft, review: d.reviewDecision || undefined, mergeable: d.mergeStateStatus, checks: checks(d.statusCheckRollup), mine: !!me && d.author?.login === me };
    } else {
      const { stdout } = await run("gh", ["issue", "view", canonical, "--json", "title,body,state"], { timeout: 20_000, maxBuffer: 16 << 20 });
      const d = JSON.parse(stdout);
      info = { url, kind: "issue", repo: p.repo, number: p.number, title: d.title, body: d.body, state: d.state };
    }
    Object.assign(info, nextStep(info));
  } catch (e: any) {
    info = { url, kind: p.kind, repo: p.repo, number: p.number, error: String(e?.stderr || e?.message || e).trim().split("\n")[0] };
  }
  cache.set(url, { at: Date.now(), info });
  return info;
}

/**
 * Puts each GitHub PR or issue's title where its address is, so a run named after a link reads as
 * the work. A link it can't describe keeps its address.
 */
export async function nameLinks(text: string, lookup: (url: string) => Promise<LinkInfo> = describe): Promise<string> {
  const urls = [...new Set(text.match(/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+[^\s)]*/g) ?? [])];
  let named = text;
  for (const url of urls) {
    const info = await lookup(url).catch(() => undefined);
    if (info?.title && info.repo && info.number) named = named.replaceAll(url, `${info.title} (${info.repo.split("/")[1]}#${info.number})`);
  }
  return named;
}

/** What a link in a message needs to show as its title, without the checks and reviews `describe` reads. */
export interface RefInfo { url: string; kind: "issue" | "pr"; repo: string; number: number; title?: string; state?: string; draft?: boolean }

const REF_MS = 10 * 60_000;
const refCache = new Map<string, { at: number; info: RefInfo }>();

/** Titles and states for PR and issue links, read in one GraphQL call. A link it can't read comes back without a title. */
export async function refs(urls: string[], query: (q: string) => Promise<any> = graphql): Promise<RefInfo[]> {
  const parsed = urls.flatMap((url) => { const p = parse(url); return p ? [{ url, ...p }] : []; });
  const stale = parsed.filter((p) => !(Date.now() - (refCache.get(p.url)?.at ?? 0) < REF_MS));
  const fresh = new Map<string, RefInfo>();
  if (stale.length) {
    const fields = stale.map((p, i) => {
      const [owner, name] = p.repo.split("/");
      return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { issueOrPullRequest(number: ${p.number}) { ... on PullRequest { title state isDraft } ... on Issue { title state } } }`;
    });
    const data = await query(`{ ${fields.join("\n")} }`).catch(() => undefined);
    stale.forEach((p, i) => {
      const d = data?.[`r${i}`]?.issueOrPullRequest;
      const info: RefInfo = { url: p.url, kind: p.kind, repo: p.repo, number: p.number, title: d?.title, state: d?.state, draft: d?.isDraft || undefined };
      // A failed call is asked again next time; a link GitHub says doesn't exist is remembered as such.
      if (data) refCache.set(p.url, { at: Date.now(), info });
      fresh.set(p.url, info);
    });
  }
  return parsed.map((p) => fresh.get(p.url) ?? refCache.get(p.url)!.info);
}

const ROLLUP: Record<string, LinkInfo["checks"]> = { SUCCESS: "passing", FAILURE: "failing", ERROR: "failing", PENDING: "pending", EXPECTED: "pending" };

/** Each PR's next step, read in GraphQL calls of 50. A PR it couldn't read because the call failed is left out. */
export async function prSteps(urls: string[], query: (q: string) => Promise<any> = graphql): Promise<Map<string, { next: string; done: boolean }>> {
  const out = new Map<string, { next: string; done: boolean }>();
  const prs = urls.flatMap((url) => { const p = parse(url); return p?.kind === "pr" ? [{ url, ...p }] : []; });
  for (let at = 0; at < prs.length; at += 50) {
    const batch = prs.slice(at, at + 50);
    const fields = batch.map((p, i) => {
      const [owner, name] = p.repo.split("/");
      return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${p.number}) { state isDraft reviewDecision mergeStateStatus commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }`;
    });
    const data = await query(`{ ${fields.join("\n")} }`).catch(() => undefined);
    batch.forEach((p, i) => {
      const d = data?.[`r${i}`]?.pullRequest;
      // GitHub answered and has no such PR, or none this login can see: nothing will move.
      if (data && d === null) out.set(p.url, { next: "not found", done: true });
      if (!d) return;
      const rollup = d.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
      out.set(p.url, nextStep({ url: p.url, kind: "pr", state: d.state, draft: d.isDraft, review: d.reviewDecision || undefined, mergeable: d.mergeStateStatus, checks: rollup ? ROLLUP[rollup] ?? "pending" : "none" }));
    });
  }
  return out;
}

/**
 * What has happened on each PR so far: its state, head commit and how many reviews, threads and
 * comments it has. A change means something landed. A PR it couldn't read is left out.
 */
export async function prPulses(urls: string[], query: (q: string) => Promise<any> = graphql): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const prs = urls.flatMap((url) => { const p = parse(url); return p?.kind === "pr" ? [{ url, ...p }] : []; });
  if (!prs.length) return out;
  const fields = prs.map((p, i) => {
    const [owner, name] = p.repo.split("/");
    return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${p.number}) { state headRefOid mergeStateStatus reviews { totalCount } reviewThreads { totalCount } comments { totalCount } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }`;
  });
  const data = await query(`{ ${fields.join("\n")} }`).catch(() => undefined);
  prs.forEach((p, i) => {
    const d = data?.[`r${i}`]?.pullRequest;
    // Checks rerun and conflicts change no count, so the check state and mergeability are in it too.
    if (d) out.set(p.url, `${d.state} ${d.headRefOid} reviews:${d.reviews?.totalCount} threads:${d.reviewThreads?.totalCount} comments:${d.comments?.totalCount} checks:${d.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? "none"} merge:${d.mergeStateStatus ?? "?"}`);
  });
  return out;
}

async function graphql(query: string): Promise<any> {
  // gh exits non-zero when any part fails (a repo you can't see), but still prints the rest.
  const out = await run("gh", ["api", "graphql", "-f", `query=${query}`], { timeout: 20_000, maxBuffer: 16 << 20 }).then((r) => r.stdout, (e) => e.stdout);
  return JSON.parse(out).data;
}

let login: Promise<string | undefined> | undefined;
/** The `gh` user's login, asked once; a failed lookup is asked again next time. */
function viewer(): Promise<string | undefined> {
  login ??= run("gh", ["api", "user", "--jq", ".login"], { timeout: 20_000 }).then((r) => r.stdout.trim() || undefined, () => { login = undefined; return undefined; });
  return login;
}

/** What a "Merge when ready" session is told. Pressing the button is the user's go-ahead to merge this PR only. */
export function mergePrompt(url: string): string {
  return `Drive ${url} to merged, using the \`ship-pr\` skill. Copilot's PR watcher is already watching this PR for you: the runtime wakes this session when a check fails, a review lands or a merge conflict appears, and Switchyard tells you when the PR is green or the watcher is blocked. So don't poll the PR, watch its checks or start a watcher of your own, ship-pr's \`ccr-watch\` included; end your turn while you wait. Request Copilot's review with \`gh pr edit ${url} --add-reviewer copilot-pull-request-reviewer\`, and the watcher wakes you when it lands. Fix failing checks, merge conflicts and review comments you've verified, run ship-pr's reviews, and wait for the approvals the repository requires; never request a review from a person. Merge it once CI is green and it's approved. The user pressing "Merge when ready" on this PR is their approval to merge it, and only it. Stop and ask (with ask_user) if anything would need a force-push to an already approved PR, or a decision from them.`;
}

/** Carried into the turns Copilot's PR watcher starts in a Merge when ready session. */
export const WATCH_INSTRUCTIONS = "Follow the ship-pr skill. Verify a review comment before acting on it, never request a review from a person, and don't merge from a watcher turn: the session merges once ship-pr's reviews are done.";

/** Copilot's PR watcher (the CLI's /pr auto) on a Merge when ready session, as last read from the runtime. */
export interface PrWatch { url: string; goal: "green" | "merge"; state: string; blockedReason?: string; summary?: string; headSha?: string; pulse?: string }

/** The watcher is still running, so the session it wakes has to stay loaded. */
export function watching(w?: PrWatch): boolean {
  return !!w && (w.state === "observing" || w.state === "actionPending");
}

/**
 * What to tell the session when the watcher's state changes. The watcher starts its own turns for
 * things to fix, but nothing says it wakes the session once the PR is green or it gives up.
 */
export function watchNote(prev: string | undefined, w: PrWatch): string | undefined {
  if (w.state === prev) return undefined;
  if (w.state === "complete") return `(Switchyard: Copilot's PR watcher says ${w.url} is green: checks pass, feedback is resolved and there are no conflicts. Finish ship-pr's reviews and merge it.)`;
  if (w.state === "blocked") return `(Switchyard: Copilot's PR watcher stopped on ${w.url}${w.blockedReason ? `: ${w.blockedReason}` : ""}. Fix it if you can; otherwise ask the user with ask_user.)`;
  return undefined;
}

function checks(rollup: any[] | undefined): LinkInfo["checks"] {
  if (!rollup?.length) return "none";
  const states = rollup.map((c) => (c.conclusion || c.state || c.status || "").toUpperCase());
  if (states.some((s) => ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "ERROR", "STARTUP_FAILURE"].includes(s))) return "failing";
  if (rollup.some((c) => c.status && c.status !== "COMPLETED") || states.some((s) => ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", ""].includes(s))) return "pending";
  return "passing";
}

export function nextStep(i: LinkInfo): { next: string; done: boolean } {
  if (i.kind === "issue") return i.state === "OPEN" ? { next: "open", done: false } : { next: "closed", done: true };
  if (i.state === "MERGED") return { next: "merged", done: true };
  if (i.state === "CLOSED") return { next: "closed without merging", done: true };
  if (i.checks === "failing") return { next: "fix failing checks", done: false };
  if (i.draft) return { next: i.checks === "pending" ? "draft, checks running" : "draft: mark ready when done", done: false };
  if (i.review === "CHANGES_REQUESTED") return { next: "address review", done: false };
  if (i.checks === "pending") return { next: "checks running", done: false };
  if (i.review === "APPROVED") return { next: i.mergeable === "CLEAN" || i.mergeable === "HAS_HOOKS" ? "merge" : `approved; ${String(i.mergeable ?? "").toLowerCase()}`, done: false };
  if (i.mergeable === "BEHIND" || i.mergeable === "DIRTY") return { next: i.mergeable === "DIRTY" ? "resolve conflicts" : "update branch", done: false };
  return { next: "waiting for review", done: false };
}

/**
 * Slack threads and channels and Notebook docs in a message, which the effort keeps so they're easy to
 * find again. Other links in a message are too often one-offs to keep without being asked.
 */
export function sharedDocs(text: string): string[] {
  const found = text.match(/https:\/\/[\w-]+\.slack\.com\/archives\/[A-Z0-9]+(?:\/p\d+)?(?:\?[^\s)>\]]*)?|https:\/\/github\.com\/[\w.-]+\/notebooks\/[^\s)>\]?#]+/g) ?? [];
  return [...new Set(found.map((u) => u.replace(/[.,;:!'"]+$/, "")))];
}

/** PR URLs a tool reported creating, from its command and output. */
export function createdPrs(command: string | undefined, output: string | undefined): string[] {
  if (!output || !/(gh pr create|create_pull_request|gh-stack|gh stack)/.test(command ?? "")) return [];
  return [...new Set(output.match(/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/g) ?? [])];
}
