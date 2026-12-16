// `switchyard doctor`: checks what Switchyard needs on this Mac and says how to fix what's missing.
// It imports only paths.ts and tailnet.ts, so it still runs when the Copilot SDK or node_modules is missing.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { TAILSCALE_CLIS } from "./tailnet.ts";
import { BROWSER, CLI_PKG, COPILOT_BIN, HOME, PORT, ROOT, SRC, launchLabel } from "./paths.ts";

const run = promisify(execFile);

export type Level = "ok" | "warn" | "fail";
export interface Check { name: string; level: Level; detail: string }

const ok = (name: string, detail: string): Check => ({ name, level: "ok", detail });
const warn = (name: string, detail: string): Check => ({ name, level: "warn", detail });
const fail = (name: string, detail: string): Check => ({ name, level: "fail", detail });

/** Node's major version is new enough to run the broker's TypeScript directly. */
export function nodeCheck(version: string): Check {
  const major = Number(version.replace(/^v/, "").split(".")[0]);
  return major >= 24 ? ok("Node", version) : fail("Node", `${version}; Switchyard needs Node 24 or newer`);
}

/** The newest CLI version in `dir` that unpacked its SDK. */
export function newestSdk(dir: string): string | undefined {
  let names: string[];
  try { names = readdirSync(dir); } catch { return undefined; }
  return names.filter((n) => /^\d/.test(n) && existsSync(join(dir, n, "copilot-sdk"))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
}

const has = (cmd: string): Promise<boolean> => run("/bin/sh", ["-c", `command -v ${cmd}`]).then(() => true, () => false);

export async function checks(): Promise<Check[]> {
  const out: Check[] = [];
  out.push(process.platform === "darwin" ? ok("macOS", process.arch) : fail("macOS", `${process.platform}; Switchyard runs on macOS only`));
  out.push(nodeCheck(process.version));
  out.push(existsSync(join(ROOT, "node_modules")) ? ok("npm packages", "installed") : fail("npm packages", `missing; run npm install in ${ROOT}`));
  out.push(existsSync(COPILOT_BIN) ? ok("Copilot CLI", COPILOT_BIN) : fail("Copilot CLI", "not found; install it (brew install copilot-cli) or set SWITCHYARD_COPILOT to its path"));
  const sdk = newestSdk(CLI_PKG);
  out.push(sdk ? ok("Copilot SDK", `${CLI_PKG}/${sdk}`) : fail("Copilot SDK", `nothing in ${CLI_PKG}; run copilot once so it unpacks itself`));
  let linked: string | undefined;
  try { linked = realpathSync(join(ROOT, "vendor/copilot-sdk")); } catch {}
  out.push(linked ? ok("SDK link", linked) : warn("SDK link", "vendor/copilot-sdk isn't linked yet; bin/switchyard links it on its next start"));
  out.push(BROWSER ? ok("Browser", BROWSER) : warn("Browser", "no Edge, Chrome, Brave or Chromium; windows open as tabs in the default browser (set SWITCHYARD_BROWSER to pick one)"));
  if (!(await has("gh"))) out.push(fail("GitHub CLI", "gh isn't on PATH; install it (brew install gh)"));
  else out.push(await run("gh", ["auth", "status"]).then(() => ok("GitHub CLI", "signed in"), () => fail("GitHub CLI", "not signed in; run gh auth login")));
  out.push(existsSync(SRC) ? ok("Source folder", SRC) : warn("Source folder", `${SRC} doesn't exist; Switchyard creates efforts under it (set SWITCHYARD_SRC to use another)`));
  const plist = join(HOME, "Library/LaunchAgents", `${launchLabel()}.plist`);
  out.push(existsSync(plist) ? ok("LaunchAgent", plist) : warn("LaunchAgent", "not installed; run switchyard install so the broker starts at login"));
  out.push(await fetch(`http://127.0.0.1:${PORT}/api/state`).then((r) => r.ok ? ok("Broker", `serving http://127.0.0.1:${PORT}`) : warn("Broker", `port ${PORT} answered ${r.status}`), () => warn("Broker", "not running; switchyard open starts it")));
  const optional: [string, boolean, string][] = [
    ["AeroSpace", await has("aerospace"), "placing windows on workspaces"],
    ["SketchyBar", await has("sketchybar"), "the menu bar status"],
    ["Tailscale", TAILSCALE_CLIS.some((f) => existsSync(f)), "opening Switchyard on your phone"],
  ];
  for (const [name, found, what] of optional) out.push(ok(name, found ? "installed" : `not installed (optional, for ${what})`));
  return out;
}

export function report(list: Check[]): string {
  const mark = { ok: "✓", warn: "!", fail: "✗" };
  return list.map((c) => `${mark[c.level]} ${c.name}: ${c.detail}`).join("\n");
}

if (import.meta.main) {
  const list = await checks();
  console.log(report(list));
  if (list.some((c) => c.level === "fail")) process.exit(1);
}
