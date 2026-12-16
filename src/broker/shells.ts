// Finds the shell server (src/shells/main.ts) or starts one, and connects a window's Shell panel
// to it. The server outlives the broker, so a shell keeps running across a broker restart and a
// window that reconnects afterwards finds it again.
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync } from "node:fs";
import { connect, type Socket as Tcp } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { ROOT, SHELLS_DIR, SHELLS_FILE, STATE_DIR } from "./paths.ts";
import { alive } from "./resources.ts";
import { line, lines, type Out, type ShellInfo } from "../shells/protocol.ts";
import type { Socket as WebSocket } from "./ws.ts";

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface ServerInfo { pid: number; started: string; port: number; token: string }

/** Past this many bytes queued to a window, output from the server waits until the window catches up. */
const SLOW_WINDOW_BYTES = 1 << 20;

export function readShellsFile(): ServerInfo | undefined {
  try {
    const info = JSON.parse(readFileSync(SHELLS_FILE, "utf8"));
    return Number.isInteger(info?.pid) && Number.isInteger(info?.port) && typeof info?.token === "string" ? info : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `info` still describes a running shell server, not a PID the system has since reused. */
async function isServer(info: ServerInfo): Promise<boolean> {
  if (!alive(info.pid)) return false;
  const ps = (field: string) => run("ps", ["-o", `${field}=`, "-p", String(info.pid)]).then((r) => r.stdout.trim(), () => "");
  const [started, command] = await Promise.all([ps("lstart"), ps("command")]);
  return !!info.started && started === info.started && /\/src\/shells\/main\.ts\b/.test(command);
}

let starting: Promise<ServerInfo> | undefined;

/** The running shell server, started if there isn't one. */
function server(): Promise<ServerInfo> {
  if (starting) return starting;
  const start = (async (): Promise<ServerInfo> => {
    const found = readShellsFile();
    if (found && (await isServer(found))) return found;
    rmSync(SHELLS_FILE, { force: true });
    const log = openSync(join(STATE_DIR, "shells.log"), "a");
    // In its own session, so it isn't stopped with the broker's process group.
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(SHELLS_DIR, "main.ts")], { cwd: ROOT, detached: true, stdio: ["ignore", log, log], env: process.env });
    closeSync(log);
    child.unref();
    let exited = false;
    child.on("exit", () => { exited = true; });
    for (let waited = 0; waited < 15_000 && !exited; waited += 100) {
      const info = readShellsFile();
      if (info && info.pid === child.pid) return info;
      await sleep(100);
    }
    if (!exited) try { child.kill("SIGKILL"); } catch {}
    throw new Error(`the shell server didn't start; see ${join(STATE_DIR, "shells.log")}`);
  })().finally(() => { starting = undefined; });
  starting = start;
  return start;
}

/** The shell server's PID, if one is running, so stopping the broker can leave it and its shells alone. */
export const serverPid = (): number | undefined => {
  const info = readShellsFile();
  return info && alive(info.pid) ? info.pid : undefined;
};

/** Stops the shell server, which ends every shell. */
export async function stopShells(): Promise<void> {
  const info = readShellsFile();
  if (!info || !(await isServer(info))) return;
  try { process.kill(info.pid, "SIGTERM"); } catch {}
  for (let waited = 0; waited < 6000 && alive(info.pid); waited += 100) await sleep(100);
  if (alive(info.pid)) try { process.kill(info.pid, "SIGKILL"); } catch {}
}

/** Sends one request and reads the one reply. Without a server running, `list` doesn't start one. */
async function ask(msg: { op: "list" } | { op: "end"; id: string }): Promise<Out> {
  const info = msg.op === "list" ? readShellsFile() : await server();
  if (!info || (msg.op === "list" && !(await isServer(info)))) return { t: "list", shells: [] };
  return new Promise((resolve, reject) => {
    const tcp = connect(info.port, "127.0.0.1");
    tcp.on("connect", () => tcp.write(line({ token: info.token, ...msg })));
    const read = lines((m: Out) => { resolve(m); tcp.end(); });
    tcp.on("data", (chunk: Buffer) => { try { read(chunk); } catch { tcp.destroy(); } });
    tcp.on("error", reject);
    tcp.on("close", () => reject(new Error("the shell server closed the connection")));
  });
}

export async function listShells(): Promise<ShellInfo[]> {
  const out = await ask({ op: "list" });
  return out.t === "list" ? out.shells : [];
}

export async function endShell(id: string): Promise<void> {
  const out = await ask({ op: "end", id });
  if (out.t === "error") throw new Error(out.error);
}

/**
 * Joins a window's WebSocket to a shell: a new one in `cwd`, or the running one `id` names. The
 * window's keystrokes go to the shell and its output comes back, until either side closes.
 */
export async function bridge(ws: WebSocket, want: { id?: string; cwd: string; cols: number; rows: number }, takeInput: (fn: (text: string) => void) => void): Promise<void> {
  const fail = (error: string) => { ws.send(JSON.stringify({ t: "error", error })); ws.close(); };
  let info: ServerInfo;
  try { info = await server(); } catch (e: any) { return fail(e.message); }
  const tcp: Tcp = connect(info.port, "127.0.0.1");
  tcp.setNoDelay(true);
  // Written before any keystrokes: the socket sends what it's given in order once it connects.
  tcp.write(line(want.id ? { token: info.token, op: "attach", id: want.id, cols: want.cols, rows: want.rows } : { token: info.token, op: "open", cwd: want.cwd, cols: want.cols, rows: want.rows }));
  const read = lines((m: Out) => {
    ws.send(JSON.stringify(m));
    // A window that falls behind holds the server back, and the server drops it if it falls far
    // enough; the window then reconnects to the screen as it is.
    if (ws.buffered() > SLOW_WINDOW_BYTES) tcp.pause();
  });
  tcp.on("data", (chunk: Buffer) => { try { read(chunk); } catch { tcp.destroy(); } });
  ws.onDrain(() => tcp.resume());
  tcp.on("error", (e) => fail(`couldn't reach the shell server: ${e.message}`));
  tcp.on("close", () => ws.close());
  ws.onClose(() => tcp.destroy());
  takeInput((text) => {
    let msg: any;
    try { msg = JSON.parse(text); } catch { return; }
    if ((msg?.t === "i" && typeof msg.d === "string") || msg?.t === "r") tcp.write(line(msg));
  });
}
