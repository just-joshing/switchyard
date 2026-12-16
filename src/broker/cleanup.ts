// Removing worktrees once the PRs they were for are merged or closed: an archived effort's, after
// the user confirms them, and a conversation's, by itself once all its PRs are done (tidy()).
// It only ever runs `git worktree remove` and `git branch -D`, on worktrees found through the
// PRs or the symlinks in an effort's folder. Session logs, Switchyard's state and the effort folder are mined later
// for what went wrong, and archived sessions must stay resumable, so guard() refuses them all.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { parse } from "./github.ts";
import { COPILOT_HOME, EFFORTS_DIR, HOME, SRC, STATE_DIR } from "./paths.ts";

const run = promisify(execFile);

export interface PrInfo { url: string; repo: string; number: number; state: string; branch: string; headOid?: string; mergeCommit?: string }
export interface Worktree { path: string; head?: string; branch?: string; detached: boolean; locked: boolean; prunable: boolean }
export interface Facts { working?: boolean; prState: string; detached: boolean; dirty: boolean; moved?: boolean; recoverable: boolean }

export interface Candidate {
  path: string;
  repo: string;
  branch: string;
  clone: string;
  pr: number;
  prState: string;
  url: string;
  /** The commit it was checked at, so removal can tell it moved since. */
  head?: string;
  action: "remove" | "keep";
  /** Why it's kept, in a few plain words. */
  reason?: string;
}

/** Folders cleanup must never remove: `inside` ones nothing beneath may go either, `contain` ones only can't be swallowed whole. */
export interface Protected {
  inside: string[];
  contain: string[];
  /** When set, only worktrees beneath this folder may go. */
  under?: string;
  /** Folders sessions work in. A worktree that is one, or holds one, stays. */
  cwds?: string[];
  /** Keep locked worktrees, for cleanup no one confirms. */
  locked?: boolean;
}

export interface Deps {
  lookupPr: (url: string) => Promise<PrInfo | undefined>;
  /** The newest PR from this branch, for a worktree found through the effort folder. */
  branchPr?: (repo: string, branch: string) => Promise<PrInfo | undefined>;
  /** The effort's folder. The `effort` command links each of its worktrees there. */
  effortDir?: string;
  src: string;
  protect: Protected;
}

export const defaultProtected = (effortDir: string): Protected => ({ inside: [COPILOT_HOME, STATE_DIR, EFFORTS_DIR, effortDir], contain: [HOME, SRC] });

export function parseWorktrees(porcelain: string): Worktree[] {
  const out: Worktree[] = [];
  for (const block of porcelain.split(/\n\s*\n/)) {
    const w: Worktree = { path: "", detached: false, locked: false, prunable: false };
    for (const line of block.split("\n")) {
      const [key, ...rest] = line.split(" ");
      const value = rest.join(" ");
      if (key === "worktree") w.path = value;
      else if (key === "HEAD") w.head = value;
      else if (key === "branch") w.branch = value.replace(/^refs\/heads\//, "");
      else if (key === "detached") w.detached = true;
      else if (key === "locked") w.locked = true;
      else if (key === "prunable") w.prunable = true;
    }
    if (w.path) out.push(w);
  }
  return out;
}

/** Undefined means remove; otherwise the reason to keep it. */
export function decide(f: Facts): string | undefined {
  if (f.working) return "a session in this effort is still working";
  if (f.prState === "OPEN") return "PR still open";
  // A branch that never had a PR goes like a closed one: only once its work is on GitHub.
  if (f.prState !== "MERGED" && f.prState !== "CLOSED" && f.prState !== "NONE") return `PR is ${f.prState.toLowerCase() || "unknown"}`;
  if (f.detached) return "detached HEAD, not on the PR's branch";
  if (f.dirty) return "uncommitted changes";
  if (f.moved) return "branch isn't where its PR left it";
  if (!f.recoverable) return "has commits that aren't on GitHub";
  return undefined;
}

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (child: string, parent: string) => child === parent || child.startsWith(`${parent.replace(/\/$/, "")}/`);

/**
 * Refuses anything but a linked worktree that `git worktree list` reports for this clone, on the
 * branch about to be deleted. Returns the reason, or undefined when removal may go ahead.
 */
export function guard(path: string, branch: string, clone: string, listed: Worktree[], protect: Protected): string | undefined {
  if (!isAbsolute(path)) return "not an absolute path";
  const p = real(path);
  const main = listed[0];
  if (!main || p === real(clone) || p === real(main.path)) return "that's the main clone";
  const entry = listed.slice(1).find((w) => real(w.path) === p);
  if (!entry) return "git doesn't list it as a worktree of this clone";
  if (entry.detached || entry.branch !== branch) return "no longer on the PR's branch";
  if (!branch || branch === main.branch) return "that's the main clone's branch";
  if (protect.locked && entry.locked) return "it's locked";
  for (const dir of [...protect.inside, real(clone)].map(real)) if (within(p, dir) || within(dir, p)) return `protected location (${dir})`;
  for (const dir of protect.contain.map(real)) if (within(dir, p)) return `protected location (${dir})`;
  if (protect.under && (!within(p, real(protect.under)) || p === real(protect.under))) return `not in ${protect.under}`;
  if (protect.cwds?.some((dir) => within(real(dir), p))) return "a session works in it";
  return undefined;
}

const git = (dir: string, args: string[]) => run("git", ["-C", dir, ...args], { timeout: 30_000, maxBuffer: 16 << 20 }).then((r) => r.stdout);
const succeeds = (dir: string, args: string[]) => git(dir, args).then(() => true, () => false);

export async function lookupPr(url: string): Promise<PrInfo | undefined> {
  const p = parse(url);
  if (p?.kind !== "pr") return undefined;
  const { stdout } = await run("gh", ["pr", "view", `https://github.com/${p.repo}/pull/${p.number}`, "--json", "state,headRefName,headRefOid,mergeCommit"], { timeout: 20_000, maxBuffer: 1 << 20 });
  const d = JSON.parse(stdout);
  return { url, repo: p.repo, number: p.number, state: d.state, branch: d.headRefName, headOid: d.headRefOid, mergeCommit: d.mergeCommit?.oid };
}

export async function lookupBranchPr(repo: string, branch: string): Promise<PrInfo | undefined> {
  const { stdout } = await run("gh", ["pr", "list", "-R", repo, "--head", branch, "--state", "all", "--limit", "1", "--json", "number,url,state,headRefName,headRefOid,mergeCommit"], { timeout: 20_000, maxBuffer: 1 << 20 });
  const [d] = JSON.parse(stdout);
  return d && { url: d.url, repo, number: d.number, state: d.state, branch: d.headRefName, headOid: d.headRefOid, mergeCommit: d.mergeCommit?.oid };
}

const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const repoOf = (remote: string) => remote.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/)?.[1]?.toLowerCase();

/** The main clone of `owner/repo` under src: one whose origin is that repo, else one with it as another remote. */
export async function findClone(src: string, repo: string): Promise<string | undefined> {
  const name = repo.split("/")[1];
  const want = repo.toLowerCase();
  let fallback: string | undefined;
  for (const owner of readdirSync(src)) {
    if (owner.startsWith(".") || owner === "worktrees" || owner === "efforts") continue;
    const dir = join(src, owner, name);
    if (!isDir(join(dir, ".git"))) continue;
    const remotes = await git(dir, ["remote", "-v"]).catch(() => "");
    const found = remotes.split("\n").map((l) => l.split(/\s+/)).filter(([, url]) => repoOf(url ?? "") === want);
    if (found.some(([r]) => r === "origin")) return dir;
    if (found.length) fallback ??= dir;
  }
  return fallback;
}

async function recoverable(path: string, clone: string, pr: PrInfo): Promise<boolean> {
  if ((await git(path, ["branch", "-r", "--contains", "HEAD"]).catch(() => "")).trim()) return true;
  // A squash or rebase merge leaves the branch's own commits off main. Those count as landed once
  // the merge is on main, since check() keeps a worktree with anything beyond what the PR last pushed.
  if (!pr.mergeCommit || !pr.headOid) return false;
  // A clone nobody has fetched since the merge doesn't have it yet.
  if (!await succeeds(clone, ["cat-file", "-e", `${pr.mergeCommit}^{commit}`])) await succeeds(clone, ["fetch", "-q", "origin"]);
  return succeeds(clone, ["merge-base", "--is-ancestor", pr.mergeCommit, "origin/HEAD"]);
}

/**
 * Whether the worktree has commits its PR's last push doesn't, which may belong to a newer PR from
 * the same branch name. A last push made on GitHub is fetched first; one that can't be read counts as moved.
 */
async function pastPr(path: string, clone: string, pr: PrInfo): Promise<boolean> {
  if (!pr.headOid) return false;
  if (!await succeeds(clone, ["cat-file", "-e", `${pr.headOid}^{commit}`])) await succeeds(clone, ["fetch", "-q", "origin", `refs/pull/${pr.number}/head`]);
  return !await succeeds(path, ["merge-base", "--is-ancestor", "HEAD", pr.headOid]);
}

async function check(pr: PrInfo, clone: string, w: Worktree, listed: Worktree[], working: boolean, deps: Deps): Promise<Candidate> {
  const base = { path: w.path, repo: pr.repo, branch: pr.branch, clone, pr: pr.number, prState: pr.state, url: pr.url, head: w.head };
  const refused = guard(w.path, pr.branch, clone, listed, deps.protect);
  if (refused) return { ...base, action: "keep", reason: refused };
  const dirty = !!(await git(w.path, ["status", "--porcelain"]).catch(() => "?")).trim();
  const facts = { working, prState: pr.state, detached: w.detached, dirty, moved: await pastPr(w.path, clone, pr), recoverable: false };
  // Skip the slower checks once there's a reason to keep it already.
  if (!decide({ ...facts, recoverable: true })) facts.recoverable = await recoverable(w.path, clone, pr);
  const reason = decide(facts);
  return reason ? { ...base, action: "keep", reason } : { ...base, action: "remove" };
}

/** Worktrees of GitHub clones that the effort folder's symlinks point at. */
async function folderWorktrees(dir: string): Promise<{ target: string; clone: string; repo: string }[]> {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isSymbolicLink()) continue;
    const target = real(join(dir, e.name));
    if (!isDir(target)) continue;
    const common = (await git(target, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => "")).trim();
    if (!common.endsWith("/.git")) continue;
    const clone = dirname(common);
    const repo = repoOf((await git(clone, ["remote", "get-url", "origin"]).catch(() => "")).trim());
    if (repo && real(clone) !== target) out.push({ target, clone, repo });
  }
  return out;
}

/** What cleanup would do for these links and the effort folder, without changing anything. */
export async function plan(links: string[], working: boolean, deps: Deps): Promise<Candidate[]> {
  const prs = await Promise.all(links.filter((l) => parse(l)?.kind === "pr").map((l) => deps.lookupPr(l).catch(() => undefined)));
  const out: Candidate[] = [];
  if (!existsSync(deps.src)) return out;
  for (const pr of prs) {
    if (!pr?.branch) continue;
    const clone = await findClone(deps.src, pr.repo);
    if (!clone) continue;
    const listed = parseWorktrees(await git(clone, ["worktree", "list", "--porcelain"]).catch(() => ""));
    const w = listed.slice(1).find((x) => x.branch === pr.branch && !x.prunable);
    if (!w || out.some((c) => c.path === w.path)) continue;
    out.push(await check(pr, clone, w, listed, working, deps));
  }
  const { effortDir, branchPr } = deps;
  if (effortDir && branchPr) for (const { target, clone, repo } of await folderWorktrees(effortDir)) {
    const listed = parseWorktrees(await git(clone, ["worktree", "list", "--porcelain"]).catch(() => ""));
    const w = listed.slice(1).find((x) => real(x.path) === target && !x.prunable);
    if (!w?.branch || out.some((c) => real(c.path) === target)) continue;
    const pr = await branchPr(repo, w.branch).catch(() => null);
    // null means the lookup failed, which says nothing about whether a PR exists.
    if (pr === null) continue;
    out.push(await check(pr ?? { url: "", repo, number: 0, state: "NONE", branch: w.branch }, clone, w, listed, working, deps));
  }
  return out;
}

/**
 * Removes the confirmed worktrees that still qualify. Everything is checked again first, since
 * a PR can reopen or a session can write to one between the dialog and the click.
 */
export async function apply(links: string[], confirmed: string[], working: boolean, deps: Deps): Promise<{ removed: Candidate[]; kept: Candidate[] }> {
  const removed: Candidate[] = [], kept: Candidate[] = [];
  const now = await plan(links, working, deps);
  for (const path of confirmed) {
    const c = now.find((x) => x.path === path);
    if (!c) { kept.push({ path, repo: "", branch: "", clone: "", pr: 0, prState: "", url: "", action: "keep", reason: "no longer found for this effort's PRs" }); continue; }
    if (c.action !== "remove") { kept.push(c); continue; }
    const listed = parseWorktrees(await git(c.clone, ["worktree", "list", "--porcelain"]).catch(() => ""));
    const refused = guard(c.path, c.branch, c.clone, listed, deps.protect);
    if (refused) { kept.push({ ...c, action: "keep", reason: refused }); continue; }
    if (!c.head || listed.find((w) => w.path === c.path)?.head !== c.head) { kept.push({ ...c, action: "keep", reason: "it has new commits since the check" }); continue; }
    await git(c.clone, ["worktree", "unlock", c.path]).catch(() => {});
    // No --force: git then refuses a worktree that picked up changes since the check above.
    try { await git(c.clone, ["worktree", "remove", c.path]); }
    catch (e: any) { kept.push({ ...c, action: "keep", reason: `git wouldn't remove it: ${String(e?.stderr || e?.message || e).trim().split("\n")[0]}` }); continue; }
    // Deleted only while it still points where it was checked, so a commit made meanwhile keeps it,
    // and while no other worktree has it checked out, which update-ref doesn't check for itself.
    const elsewhere = parseWorktrees(await git(c.clone, ["worktree", "list", "--porcelain"]).catch(() => "")).some((w) => w.branch === c.branch);
    const branchGone = !elsewhere && await succeeds(c.clone, ["update-ref", "-d", `refs/heads/${c.branch}`, c.head]);
    removed.push(branchGone ? c : { ...c, reason: "branch kept: git wouldn't delete it" });
  }
  return { removed, kept };
}

/** Removes every worktree of these PRs' branches that qualifies, with no one to confirm, and says why it kept the rest. */
export async function tidy(prUrls: string[], deps: Deps): Promise<{ removed: Candidate[]; kept: Candidate[] }> {
  const found = await plan(prUrls, false, deps);
  const { removed, kept } = await apply(prUrls, found.filter((c) => c.action === "remove").map((c) => c.path), false, deps);
  return { removed, kept: [...found.filter((c) => c.action === "keep"), ...kept] };
}

/** The line a conversation shows after tidy(), or nothing when it found no worktrees. */
export function tidyNote(removed: Candidate[], kept: Candidate[]): string | undefined {
  const n = (k: number) => `${k} worktree${k === 1 ? "" : "s"}`;
  const why = [...new Set(kept.map((c) => c.reason))].join("; ");
  if (removed.length && kept.length) return `Cleaned up ${n(removed.length)}; kept ${kept.length} (${why})`;
  if (removed.length) return `Cleaned up ${n(removed.length)}`;
  return kept.length ? `Kept ${n(kept.length)}: ${why}` : undefined;
}
