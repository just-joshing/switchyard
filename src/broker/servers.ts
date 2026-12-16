// Local servers: dev servers that sessions start on this Mac (an app's dev server, a scratch
// broker), shown at the foot of the sidebar with whether they answer and which session started
// them. A tool that starts one writes a JSON file to SERVERS_DIR and removes it when it stops it:
//
//   { "name": "app.localhost", "url": "http://app.localhost", "check": "http://app.localhost/status",
//     "session": "<session id>", "detail": "optional" }
//
// `check` defaults to `url`. A server answers when `check` returns a 2xx or 3xx. A file whose
// server stopped answering stays listed as down, so a server that died without its tool noticing
// shows instead of vanishing.
import { mkdirSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { SERVERS_DIR } from "./paths.ts";

const EVERY_MS = 10_000;
const CHECK_TIMEOUT_MS = 3_000;

export interface LocalServer {
  /** The file's name without `.json`. */
  id: string;
  name: string;
  url: string;
  session?: string;
  detail?: string;
  up: boolean;
}

type Declared = Omit<LocalServer, "up"> & { check: string };

const httpUrl = (u: unknown): u is string => typeof u === "string" && /^https?:\/\//.test(u);
const text = (s: unknown) => (typeof s === "string" && s.trim() ? s.trim() : undefined);

/** One server file's contents, or undefined when it isn't a usable declaration. */
export function parseServer(id: string, raw: string): Declared | undefined {
  let s: any;
  try { s = JSON.parse(raw); } catch { return undefined; }
  if (!s || !httpUrl(s.url)) return undefined;
  const session = text(s.session), detail = text(s.detail);
  return {
    id,
    name: text(s.name) ?? new URL(s.url).host,
    url: s.url,
    check: httpUrl(s.check) ? s.check : s.url,
    ...(session ? { session } : {}),
    ...(detail ? { detail } : {}),
  };
}

function declared(dir: string): Declared[] {
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort(); } catch { return []; }
  return names.flatMap((name) => {
    try {
      const server = parseServer(name.slice(0, -5), readFileSync(join(dir, name), "utf8"));
      return server ? [server] : [];
    } catch { return []; }
  });
}

async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    await res.body?.cancel();
    return res.status >= 200 && res.status < 400;
  } catch { return false; }
}

export async function readServers(dir = SERVERS_DIR, check: (url: string) => Promise<boolean> = answers): Promise<LocalServer[]> {
  return Promise.all(declared(dir).map(async ({ check: url, ...s }) => ({ ...s, up: await check(url) })));
}

/** Reads the servers every 10 seconds and whenever the folder changes, and calls onChange when they differ. */
export class ServerBoard {
  current: LocalServer[] = [];
  private timer?: NodeJS.Timeout;
  private watcher?: FSWatcher;
  private reading?: Promise<void>;
  private again = false;
  private readonly onChange: (servers: LocalServer[]) => void;
  private readonly dir: string;

  constructor(onChange: (servers: LocalServer[]) => void, dir = SERVERS_DIR) {
    this.onChange = onChange;
    this.dir = dir;
  }

  start(): void {
    try { mkdirSync(this.dir, { recursive: true }); } catch {}
    try { this.watcher = watch(this.dir, () => this.refresh()); } catch {}
    this.refresh();
    this.timer = setInterval(() => this.refresh(), EVERY_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.watcher?.close();
  }

  // A change during a read reads again afterwards, so a file written mid-read isn't missed.
  refresh(): Promise<void> {
    if (this.reading) { this.again = true; return this.reading; }
    this.reading = readServers(this.dir).then((next) => {
      if (JSON.stringify(next) === JSON.stringify(this.current)) return;
      this.current = next;
      this.onChange(next);
    }, (e) => console.error("switchyard: couldn't read local servers", e)).finally(() => {
      this.reading = undefined;
      if (this.again) { this.again = false; void this.refresh(); }
    });
    return this.reading;
  }
}
