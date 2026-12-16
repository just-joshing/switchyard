// Opening Switchyard windows in Edge, or in another browser that takes `--app=<url>` when Edge isn't
// installed, or in a tab of the default browser when none is. Until Switchyard is installed as an Edge
// app, each window is a plain `--app=<url>` window. Once it is, windows open as that app, which paints its title bar in the
// page's theme-color (src/ui/theme.js) and runs under the app's own bundle id.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER, EDGE, HOME } from "./paths.ts";

/** Where Edge puts the small macOS app it makes for each installed web app. */
export const EDGE_APPS_DIR = join(HOME, "Applications/Edge Apps.localized");

export interface EdgeApp { id: string; bundleId: string }

/** The installed Edge app whose start URL is on `origin`, read from the app bundles in `dir`. */
export function installedApp(dir: string, origin: string): EdgeApp | undefined {
  let names: string[];
  try { names = readdirSync(dir); } catch { return undefined; }
  for (const name of names.filter((n) => n.endsWith(".app"))) {
    let plist: string;
    try { plist = readFileSync(join(dir, name, "Contents/Info.plist"), "utf8"); } catch { continue; }
    const value = (key: string) => plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
    const id = value("CrAppModeShortcutID");
    const bundleId = value("CFBundleIdentifier");
    if (value("CrBundleIdentifier") === "com.microsoft.edgemac" && id && bundleId && URL.parse(value("CrAppModeShortcutURL") ?? "")?.origin === origin) return { id, bundleId };
  }
  return undefined;
}

/** Edge's arguments to open `url` in a window of its own, as the installed app when there is one. */
export function edgeArgs(url: string, app: EdgeApp | undefined): string[] {
  return app ? [`--app-id=${app.id}`, `--app-launch-url-for-shortcuts-menu-item=${url}`] : [`--app=${url}`];
}

export function openEdgeWindow(url: string, browser = BROWSER): void {
  const [command, args] = !browser ? ["open", [url]] : browser === EDGE ? [EDGE, edgeArgs(url, installedApp(EDGE_APPS_DIR, new URL(url).origin))] : [browser, [`--app=${url}`]];
  spawn(command, args, { detached: true, stdio: "ignore" }).unref();
}
