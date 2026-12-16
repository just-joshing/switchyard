// This Mac's name on its tailnet and the account that owns it, read from the Tailscale CLI. With
// `tailscale serve` forwarding to the broker, a request from another of the owner's devices arrives
// with that name as its Host and the owner's login in Tailscale-User-Login (see refuse in server.ts).
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface Tailnet {
  /** The Mac's MagicDNS name, like mac.tail1234.ts.net. */
  host: string;
  /** The login of the account that owns this Mac's node. */
  login: string;
}

export const TAILSCALE_CLIS = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];
const KEEP_MS = 60_000;
const run = promisify(execFile);

let cached: { at: number; value: Promise<Tailnet | undefined> } | undefined;

/** This Mac's tailnet identity, or undefined while Tailscale isn't running. Read at most once a minute. */
export function tailnet(): Promise<Tailnet | undefined> {
  if (!cached || Date.now() - cached.at > KEEP_MS) cached = { at: Date.now(), value: read() };
  return cached.value;
}

async function read(): Promise<Tailnet | undefined> {
  for (const cli of TAILSCALE_CLIS) {
    const out = await run(cli, ["status", "--json", "--peers=false"], { timeout: 5000 }).then((r) => r.stdout, () => undefined);
    if (out !== undefined) return parseStatus(out);
  }
}

export function parseStatus(json: string): Tailnet | undefined {
  try {
    const s = JSON.parse(json);
    if (s.BackendState !== "Running") return undefined;
    const host = String(s.Self?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
    const login = s.User?.[String(s.Self?.UserID)]?.LoginName;
    return host && typeof login === "string" && login ? { host, login } : undefined;
  } catch {
    return undefined;
  }
}

let served: { at: number; value: Promise<Record<string, unknown> | undefined> } | undefined;

/** The HTTPS port `tailscale serve` forwards to this local port, if any. Read at most once a minute. */
export async function servedPort(local: number): Promise<number | undefined> {
  if (!served || Date.now() - served.at > KEEP_MS) served = { at: Date.now(), value: readServe() };
  return portFor(await served.value, local);
}

async function readServe(): Promise<Record<string, unknown> | undefined> {
  for (const cli of TAILSCALE_CLIS) {
    const out = await run(cli, ["serve", "status", "--json"], { timeout: 5000 }).then((r) => r.stdout, () => undefined);
    if (out !== undefined) { try { return JSON.parse(out); } catch { return undefined; } }
  }
}

/** Reads `tailscale serve status --json`: its Web map is keyed by "host:port", each with handlers that proxy somewhere. */
export function portFor(status: Record<string, any> | undefined, local: number): number | undefined {
  const backend = new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${local}/?$`);
  for (const [hostPort, web] of Object.entries(status?.Web ?? {})) {
    const proxies = Object.values((web as any)?.Handlers ?? {}).map((h: any) => String(h?.Proxy ?? ""));
    if (proxies.some((p) => backend.test(p))) return Number(hostPort.split(":").pop());
  }
}
