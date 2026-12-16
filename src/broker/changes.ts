// What's new: commits to this clone since the version a browser last saw, with any before and after
// renders the landing agent saved for each in CHANGES_DIR/<full sha>/.
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { CHANGES_DIR, ROOT } from "./paths.ts";

const run = promisify(execFile);
const MAX = 50;
// With no version to start from, the newest few stand in.
const FIRST_LOOK = 10;
const IMAGE = /\.(png|jpe?g|webp)$/i;

export interface Change { sha: string; subject: string; summary: string; date: string; images: string[] }

/** A commit body's first paragraph on one line, leaving out trailers such as Co-authored-by. */
export function firstParagraph(body: string): string {
  const paragraphs = body.trim().split(/\n\s*\n/).filter((p) => !p.split("\n").every((l) => /^[A-Za-z-]+: \S/.test(l.trim())));
  return (paragraphs[0] ?? "").split("\n").map((l) => l.trim()).join(" ").trim();
}

/** `git log` output in the format changesSince asks for, newest first. */
export function parseLog(out: string): Omit<Change, "images">[] {
  return out.split("\x1e").map((r) => r.replace(/^\n/, "")).filter(Boolean).map((r) => {
    const [sha, subject, body, date] = r.split("\x1f");
    return { sha, subject, summary: firstParagraph(body ?? ""), date: (date ?? "").trim() };
  });
}

const git = (...args: string[]) => run("git", ["-C", ROOT, ...args], { timeout: 10_000, maxBuffer: 8 << 20 }).then((r) => r.stdout.trim());

/**
 * Commits after `since` up to the clone's HEAD, newest first. Without a `since` this clone has
 * behind HEAD, there's no telling what was seen, so it gives the newest few.
 */
export async function changesSince(since?: string): Promise<{ head: string; changes: Change[] }> {
  const head = await git("rev-parse", "HEAD");
  if (since === head) return { head, changes: [] };
  const behind = !!since && /^[0-9a-f]{7,40}$/.test(since) && await git("merge-base", "--is-ancestor", since, head).then(() => true, () => false);
  const range = behind ? [`--max-count=${MAX}`, `${since}..${head}`] : [`--max-count=${FIRST_LOOK}`, head];
  const out = await git("log", "--format=%H%x1f%s%x1f%b%x1f%cI%x1e", ...range);
  return { head, changes: parseLog(out).map((c) => ({ ...c, images: imagesOf(c.sha) })) };
}

function imagesOf(sha: string): string[] {
  const dir = join(CHANGES_DIR, sha);
  if (!existsSync(dir)) return [];
  try { return readdirSync(dir).filter((n) => IMAGE.test(n) && !n.startsWith(".")).sort(); } catch { return []; }
}

/** The file for one of a change's images, if it's really one of them. */
export function changeImage(sha: string, name: string): string | undefined {
  if (!/^[0-9a-f]{40}$/.test(sha) || !imagesOf(sha).includes(name)) return undefined;
  return join(CHANGES_DIR, sha, name);
}
