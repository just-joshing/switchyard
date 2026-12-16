// What's new in the installed Copilot CLI and its bundled SDK since someone last reviewed it for
// Switchyard, and which of the new SDK features Switchyard doesn't use yet. A nightly
// self-improvement run reads this, builds on what's worth it, then marks the version reviewed.
// The SDK ships inside each CLI version, so one version number covers both.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The SDK's API: RPC method names, session event types, and option keys as "Interface.key". */
export interface Surface { rpc: string[]; events: string[]; options: string[] }
export interface Review { cli: string; at: string; surface: Surface }
export interface ChangelogEntry { version: string; type: string; description: string }
export interface Feature { name: string; used: boolean }
export interface WhatsNew {
  from?: string;
  to: string;
  /** Release notes for the versions after `from`, up to `to`, leaving out fixes. */
  changelog: ChangelogEntry[];
  /** SDK API that `to` has and `from` didn't, each marked with whether Switchyard's source mentions it. */
  added: { rpc: Feature[]; events: Feature[]; options: Feature[] };
}

// A CLI version as it names its folders and release notes: numbers, then maybe a semver
// prerelease, like 1.0.128-2. Its other folders, like the hidden ones it unpacks into, don't match.
const VERSION = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const isVersion = (v: string) => VERSION.test(v);
const isPrerelease = (v: string) => VERSION.exec(v)?.[2] !== undefined;
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * Orders versions by number, putting a prerelease like 1.0.127-2 after 1.0.126-4 and before its
 * release 1.0.127. Tags compare as text with digits in number order: semver's order for numeric
 * tags like -2, but not for every tag semver allows.
 */
function compare(a: string, b: string): number {
  const [, numbersA = a, preA] = VERSION.exec(a) ?? [];
  const [, numbersB = b, preB] = VERSION.exec(b) ?? [];
  const releaseLast = Number(preA === undefined) - Number(preB === undefined);
  return natural(numbersA, numbersB) || releaseLast || natural(preA ?? "", preB ?? "");
}

/** Installed CLI versions that include an SDK, oldest first. */
export function installed(pkg: string): string[] {
  try { return readdirSync(pkg).filter((v) => isVersion(v) && existsSync(join(pkg, v, "copilot-sdk"))).sort(compare); } catch { return []; }
}

// Option interfaces are the ones a client or session is configured with.
const OPTION_INTERFACE = /^(CopilotClientOptions|Client\w+Options|CloudSessionOptions|SessionOptionsBase|(Create|Resume)?Session\w*Options)$/;

/** Reads the SDK's API from its compiled code and type declarations. */
export function sdkSurface(sdk: string): Surface {
  const code = readFileSync(join(sdk, "index.js"), "utf8");
  // Most calls name their method first; cancellable ones pass the connection before it.
  const rpc = new Set([...code.matchAll(/send(?:Cancellable)?Request\((?:connection, )?"([\w.]+)"/g)].map((m) => m[1]));

  const eventTypes = readFileSync(join(sdk, "generated/session-events.d.ts"), "utf8");
  const events = new Set([...eventTypes.matchAll(/^\s+type: "([\w.]+)";/gm)].map((m) => m[1]));

  const options = new Set<string>();
  let current: string | undefined;
  for (const line of readFileSync(join(sdk, "types.d.ts"), "utf8").split("\n")) {
    const start = /^export interface (\w+)\b/.exec(line);
    if (start) current = OPTION_INTERFACE.test(start[1]) ? start[1] : undefined;
    else if (line.startsWith("}")) current = undefined;
    else if (current) {
      const key = /^ {4}(\w+)\??:/.exec(line);
      if (key) options.add(`${current}.${key[1]}`);
    }
  }
  return { rpc: [...rpc].sort(), events: [...events].sort(), options: [...options].sort() };
}

/**
 * The release notes of the versions after `from`, up to `to`, newest first, leaving out fixes. A
 * review that ends at a release reads only releases. One that ends at a prerelease also reads the
 * prereleases since the last release, but not older ones, since a review ending at a release skips
 * its prereleases. A note shows once, under the newest version that lists it, and not at all if a
 * review ending at `from` would have shown it. So reviews in a row show each note once, and
 * together miss nothing one review across them would show.
 */
export function changelog(cliDir: string, from: string | undefined, to: string): ChangelogEntry[] {
  let notes: Record<string, { type?: string; description?: string }[]>;
  try { notes = JSON.parse(readFileSync(join(cliDir, "changelog.json"), "utf8")); } catch { return []; }
  const versions = Object.keys(notes).filter(isVersion).sort((a, b) => compare(b, a));
  const nonFixes = (version: string) => (Array.isArray(notes[version]) ? notes[version] : []).filter((e) => typeof e.description === "string" && e.type !== "fixed");
  const readBy = (end: string) => {
    const lastRelease = versions.find((v) => !isPrerelease(v) && compare(v, end) < 0);
    const sinceLastRelease = (v: string) => !lastRelease || compare(v, lastRelease) > 0;
    return versions.filter((v) => compare(v, end) <= 0 && (!isPrerelease(v) || (isPrerelease(end) && sinceLastRelease(v))));
  };

  const seen = new Set(from ? readBy(from).flatMap((v) => nonFixes(v).map((e) => e.description!)) : []);
  return readBy(to)
    // With nothing to compare against, only the newest version's own notes.
    .filter((v) => (from ? compare(v, from) > 0 : v === to))
    .flatMap((version) => nonFixes(version)
      .filter((e) => !seen.has(e.description!) && Boolean(seen.add(e.description!)))
      .map((e) => ({ version, type: e.type ?? "changed", description: e.description! })));
}

/** Every file's text under Switchyard's source folders, to look features up in. */
export function sourceText(dirs: string[]): string {
  const parts: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|js|mjs|html)$/.test(name)) parts.push(readFileSync(path, "utf8"));
    }
  };
  dirs.forEach(walk);
  return parts.join("\n");
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the source seems to use a feature. Session RPCs are called as `session.rpc.<rest>` and
 * server ones as `client.rpc.<name>`; events and options appear by name. It's a first pass that
 * can't see through renames, so whoever builds on a feature checks the code first.
 */
export function mentions(source: string, kind: "rpc" | "events" | "options", name: string): boolean {
  if (kind === "rpc") return source.includes(`"${name}"`) || source.includes(`rpc.${name.replace(/^session\./, "")}`);
  if (kind === "events") return source.includes(`"${name}"`) || source.includes(`'${name}'`);
  return new RegExp(`\\b${escape(name.split(".").pop()!)}\\b`).test(source);
}

/** What `to` adds over `from`'s SDK and release notes, given the source to look features up in. */
export function whatsNew(pkg: string, to: string, from: { cli?: string; surface?: Surface }, source: string): WhatsNew {
  const now = sdkSurface(join(pkg, to, "copilot-sdk"));
  const before = from.surface ?? (from.cli && existsSync(join(pkg, from.cli, "copilot-sdk")) ? sdkSurface(join(pkg, from.cli, "copilot-sdk")) : undefined);
  const added = (kind: keyof Surface): Feature[] => {
    if (!before) return [];
    const had = new Set(before[kind]);
    return now[kind].filter((n) => !had.has(n)).map((name) => ({ name, used: mentions(source, kind, name) }));
  };
  return { from: from.cli, to, changelog: changelog(join(pkg, to), from.cli, to), added: { rpc: added("rpc"), events: added("events"), options: added("options") } };
}

export function readReview(file: string): Review | undefined {
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    return typeof r?.cli === "string" && r.surface ? r : undefined;
  } catch { return undefined; }
}

/** Records `cli` as reviewed, keeping its SDK's API so the next review can compare against it once that version is gone. */
export function markReviewed(file: string, pkg: string, cli: string, now = new Date()): Review {
  const review = { cli, at: now.toISOString(), surface: sdkSurface(join(pkg, cli, "copilot-sdk")) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(review));
  renameSync(`${file}.tmp`, file);
  return review;
}

/**
 * The versions in play and, when the newest installed CLI hasn't been reviewed, what's new in it.
 * `since` compares against an installed version instead of the last review. With no review and no
 * `since`, it compares against the version installed before the newest.
 */
export function copilotStatus(opts: { pkg: string; reviewFile: string; sources: string[]; linked?: string; runtime?: string; since?: string }) {
  const versions = installed(opts.pkg);
  const newest = versions.at(-1);
  const review = readReview(opts.reviewFile);
  const base = { cli: { newest, linked: opts.linked, runtime: opts.runtime }, reviewed: review ? { cli: review.cli, at: review.at } : null };
  if (!newest) return { ...base, whatsNew: null };
  if (opts.since) {
    if (!versions.includes(opts.since)) throw new Error(`Copilot CLI ${opts.since} isn't installed with its SDK; installed: ${versions.join(", ")}`);
    return { ...base, whatsNew: whatsNew(opts.pkg, newest, { cli: opts.since }, sourceText(opts.sources)) };
  }
  if (review && compare(review.cli, newest) >= 0) return { ...base, whatsNew: null };
  const from = review ? { cli: review.cli, surface: review.surface } : { cli: versions.at(-2) };
  return { ...base, whatsNew: whatsNew(opts.pkg, newest, from, sourceText(opts.sources)) };
}
