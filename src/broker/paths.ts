import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const HOME = homedir();
export const SRC = process.env.SWITCHYARD_SRC ?? join(HOME, "src");
export const EFFORTS_DIR = join(SRC, "efforts");
export const STATE_DIR = process.env.SWITCHYARD_STATE ?? join(HOME, ".local/state/switchyard");
export const PORT = Number(process.env.SWITCHYARD_PORT ?? 7340);
/** Where the broker relays a Page's live local pages to other devices (see frames.ts). */
export const FRAME_PORT = Number(process.env.SWITCHYARD_FRAME_PORT ?? PORT + 1);
export const COPILOT_HOME = join(HOME, ".copilot");
export const SESSION_STATE_DIR = join(COPILOT_HOME, "session-state");
/** Where the Copilot CLI unpacks each version it installs. */
export const CLI_PKG = join(COPILOT_HOME, "pkg/darwin-arm64");
/** The last Copilot CLI version reviewed for new features Switchyard could use (see copilot-review.ts). */
export const COPILOT_REVIEW = join(STATE_DIR, "copilot-review.json");
export const COPILOT_SETTINGS = join(COPILOT_HOME, "settings.json");
export const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
/** Scripts whose output shows as notices in the sidebar (see notices.ts). */
export const NOTICES_DIR = process.env.SWITCHYARD_NOTICES ?? join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "switchyard/notices.d");
/** Local dev servers that tools declare, one JSON file each (see servers.ts). */
export const SERVERS_DIR = process.env.SWITCHYARD_SERVERS ?? join(STATE_DIR, "servers");
/** Automation definitions, one Markdown file each (see automations.ts). */
export const AUTOMATIONS_DIR = process.env.SWITCHYARD_AUTOMATIONS ?? join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "switchyard/automations.d");
/** Add-ons for the sidebar's icon bar, one folder each (see addons.ts). */
export const ADDONS_DIR = process.env.SWITCHYARD_ADDONS ?? join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "switchyard/addons.d");
/** Themes of your own, one CSS file each, beside the built-in ones in src/ui/themes (see themes.ts). */
export const THEMES_DIR = process.env.SWITCHYARD_THEMES ?? join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "switchyard/themes.d");
export const COPILOT_BIN = process.env.SWITCHYARD_COPILOT ?? "/opt/homebrew/bin/copilot";
export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
/** The runtime host's code (see src/host/main.ts), and where it says how to reach it. */
export const HOST_DIR = join(ROOT, "src/host");
export const HOST_FILE = join(STATE_DIR, "runtime.json");
/** The host being retired in a handover to a new runtime, while its busy sessions finish (see Hub.handover). */
export const OLD_HOST_FILE = join(STATE_DIR, "runtime-old.json");
/** The shell server's code (see src/shells/main.ts), and where it says how to reach it. */
export const SHELLS_DIR = join(ROOT, "src/shells");
export const SHELLS_FILE = join(STATE_DIR, "shells.json");
/** Cloud sessions' histories, one file each, since they have no folder in SESSION_STATE_DIR (see remote.ts). */
export const REMOTE_DIR = join(STATE_DIR, "remote");
export const remoteHistory = (id: string) => join(REMOTE_DIR, `${id}.jsonl`);
/** Before and after renders of landed UI changes, in a folder per commit (CHANGES_DIR/<full sha>/). */
export const CHANGES_DIR = join(STATE_DIR, "changes");
