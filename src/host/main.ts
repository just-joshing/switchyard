// The runtime host: a small, long-lived process that owns Switchyard's Copilot runtime, so the
// broker can restart, for an update say, without ending sessions or cutting off their turns. It
// runs `copilot --headless --stdio` as its child and lets one broker at a time talk to it over a
// loopback port (see relay.ts). The broker starts it and finds it again through HOST_FILE. It stops
// the runtime and exits once no broker has been attached for a while and no session is working.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { join } from "node:path";
import { COPILOT_BIN, HOST_FILE, SRC, STATE_DIR } from "../broker/paths.ts";
import { alive, descendants, detachedShells, killAll, processTable } from "../broker/resources.ts";
import { pinLoader, pruneLoaders } from "./loader.ts";
import { frame, frames, Relay } from "./relay.ts";

const run = promisify(execFile);
const log = (msg: string) => console.log(`${new Date().toISOString()} switchyard host ${process.pid}: ${msg}`);

/** How long the host waits for a broker before giving up, when no session is working. */
const IDLE_MS = Number(process.env.SWITCHYARD_HOST_IDLE_MINUTES ?? 10) * 60_000;
/** Without a broker this long, a session still working is taken to be stuck, and the host exits anyway. */
const MAX_UNATTENDED_MS = 12 * 60 * 60_000;

const token = randomBytes(24).toString("hex");
// Pinned to the CLI version the broker started this host for, which its HOST_FILE records, so a
// newer one installed meanwhile waits for a handover to a new host.
const pin = process.env.SWITCHYARD_CLI ? ["--prefer-version", process.env.SWITCHYARD_CLI] : [];
// The runtime lists skills with their descriptions only up to this many characters and names the
// rest without saying when to use them, so the model rarely picks those. The default (15,000) is
// smaller than a large skill list; a skill-budget check can compare against this number.
const SKILL_CHAR_BUDGET = process.env.SKILL_CHAR_BUDGET ?? "22000";
const LOADERS = join(STATE_DIR, "copilot-bin");
let copilot = COPILOT_BIN;
try { copilot = pinLoader(COPILOT_BIN, LOADERS); } catch (e: any) { log(`running ${COPILOT_BIN} itself, since copying it failed: ${e.message}`); }
const runtime = spawn(copilot, ["--headless", "--no-auto-update", "--stdio", ...pin], {
  cwd: SRC,
  env: { ...process.env, COPILOT_RUNTIME_PROCESS_FILE_LOGGING: "1", SKILL_CHAR_BUDGET },
  stdio: ["pipe", "pipe", "inherit"],
});
processTable().then((table) => pruneLoaders(LOADERS, copilot, table.map((p) => p.comm)), () => {});
const relay = new Relay((msg) => runtime.stdin.write(frame(msg)), token);

let stopping = false;
async function stop(code: number, why: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`stopping: ${why}`);
  try { if (JSON.parse(readFileSync(HOST_FILE, "utf8")).pid === process.pid) rmSync(HOST_FILE, { force: true }); } catch {}
  // End of input lets the runtime close its sessions properly; whatever is left after that,
  // its MCP servers included, is killed. Detached shell commands are meant to outlive it.
  const [table, detached] = await Promise.all([processTable().catch(() => []), detachedShells()]);
  const tree = runtime.pid ? [runtime.pid, ...descendants(table, runtime.pid, detached)] : [];
  runtime.stdin.end();
  const until = Date.now() + 5000;
  while (Date.now() < until && runtime.pid && alive(runtime.pid)) await new Promise((r) => setTimeout(r, 100));
  await killAll(tree.filter(alive));
  process.exit(code);
}

runtime.on("exit", (code, signal) => { if (!stopping) void stop(1, `the runtime exited (${signal ?? code})`); });
runtime.on("error", (e) => void stop(1, `the runtime failed to start: ${e.message}`));
runtime.stdin.on("error", () => {});
const fromRuntime = frames((msg) => relay.fromRuntime(msg));
runtime.stdout.on("data", (chunk: Buffer) => {
  try { fromRuntime(chunk); } catch (e: any) { void stop(1, `unreadable message from the runtime: ${e.message}`); }
});

const server = createServer((socket) => {
  socket.setNoDelay(true);
  const broker = relay.attach((msg) => { if (!socket.destroyed) socket.write(frame(msg)); }, () => socket.destroy());
  log("broker attached");
  const read = frames((msg) => relay.fromBroker(broker, msg));
  socket.on("data", (chunk: Buffer) => {
    try { read(chunk); } catch { socket.destroy(); }
  });
  socket.on("close", () => { relay.detach(broker); log("broker detached"); });
  socket.on("error", () => {});
});

server.listen(0, "127.0.0.1", async () => {
  const address = server.address();
  if (!address || typeof address === "string") return void stop(1, "no port to listen on");
  const { stdout } = await run("ps", ["-o", "lstart=", "-p", String(process.pid)]).catch(() => ({ stdout: "" }));
  const info = {
    pid: process.pid,
    started: stdout.trim(),
    runtimePid: runtime.pid,
    port: address.port,
    token,
    cli: process.env.SWITCHYARD_CLI,
    code: process.env.SWITCHYARD_HOST_CODE,
    sparesDetached: true,
  };
  const tmp = `${HOST_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  renameSync(tmp, HOST_FILE);
  log(`runtime ${runtime.pid} (Copilot CLI ${info.cli ?? "unknown"}) on port ${address.port}`);
});

setInterval(() => {
  const away = relay.unattendedFor();
  if (away >= MAX_UNATTENDED_MS) void stop(0, `no broker for ${Math.round(away / 3_600_000)} hours`);
  else if (away >= IDLE_MS && !relay.working().length) void stop(0, `no broker for ${Math.round(away / 60_000)} minutes and no session working`);
}, 30_000).unref();

for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void stop(0, sig));
process.on("SIGHUP", () => {});
