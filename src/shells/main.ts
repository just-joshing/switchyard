// The shell server: a small, long-lived process that owns the login shells Switchyard's Shell panel
// opens, each on a real pseudo-terminal. It runs apart from the broker and the runtime host, the
// way another Copilot session app runs each terminal under dtach, so a broker restart (any update to src/broker/
// causes one) or a new runtime doesn't end a shell mid-command. The broker starts it when a window
// first asks for a shell and finds it again through SHELLS_FILE. It exits once every shell has
// ended and nothing has been connected for a minute.
//
// Each shell's screen is also kept in a headless xterm.js, so a window that attaches later, or a
// phone after the Mac's window, gets the screen as it is now (a running `top` included) and
// the scrollback, rather than a raw replay of old output.
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { HOME, SHELLS_FILE } from "../broker/paths.ts";
import { line, lines, size, type Hello, type In, type Out, type ShellInfo } from "./protocol.ts";

const require = createRequire(import.meta.url);
const run = promisify(execFile);
const log = (msg: string) => console.log(`${new Date().toISOString()} switchyard shells ${process.pid}: ${msg}`);

const IDLE_MS = Number(process.env.SWITCHYARD_SHELLS_IDLE_SECONDS ?? 60) * 1000;
const MAX_SHELLS = 12;
const SCROLLBACK = 5000;
/** A window this far behind (a phone on a slow link under a flood of output) is dropped; it reconnects to the current screen. */
const BEHIND_BYTES = 8 << 20;

// node-pty 1.1.0's prebuilt spawn-helper comes out of npm without its execute bit, and the
// install script doesn't fix it. Without the bit every spawn fails with "posix_spawnp failed".
const ptyDir = dirname(require.resolve("node-pty/package.json"));
for (const helper of [join(ptyDir, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"), join(ptyDir, "build/Release/spawn-helper")]) {
  if (!existsSync(helper)) continue;
  try { accessSync(helper, constants.X_OK); } catch { chmodSync(helper, 0o755); }
}
const pty: typeof import("node-pty") = require("node-pty");
const { Terminal } = require("@xterm/headless") as typeof import("@xterm/headless");
const { SerializeAddon } = require("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");

interface Client { socket: Socket; live: boolean; held: string[] }
interface Shell {
  info: Omit<ShellInfo, "clients">;
  proc: import("node-pty").IPty;
  screen: import("@xterm/headless").Terminal;
  serialize: import("@xterm/addon-serialize").SerializeAddon;
  clients: Set<Client>;
}

const token = randomBytes(24).toString("hex");
const shells = new Map<string, Shell>();
const sockets = new Set<Socket>();
let quietSince = Date.now();

const LOGIN_SHELL = (() => { try { return userInfo().shell || "/bin/zsh"; } catch { return "/bin/zsh"; } })();

/** The environment a shell starts with: the broker's, less what marks it as running inside Copilot or Switchyard. */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // A copilot started from inside another inherits COPILOT_SUPERVISED and the like, and stalls.
    if (v === undefined || /^(COPILOT_|SWITCHYARD_|NODE_OPTIONS$|XPC_SERVICE_NAME$)/.test(k)) continue;
    env[k] = v;
  }
  // launchd starts the broker without a locale, and zsh then mangles anything outside ASCII.
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
  return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Switchyard", SHELL: LOGIN_SHELL };
}

const view = (s: Shell): ShellInfo => ({ ...s.info, clients: [...s.clients].filter((c) => c.live).length });
const send = (c: Client, msg: Out) => {
  if (c.socket.destroyed) return;
  if (c.socket.writableLength > BEHIND_BYTES) return void c.socket.destroy();
  c.socket.write(line(msg));
};

function open(cwd: string, cols: number, rows: number): Shell {
  if (shells.size >= MAX_SHELLS) throw new Error(`${MAX_SHELLS} shells are open already; end one first`);
  const dir = existsSync(cwd) && statSync(cwd).isDirectory() ? cwd : HOME;
  const proc = pty.spawn(LOGIN_SHELL, ["-l"], { name: "xterm-256color", cols, rows, cwd: dir, env: shellEnv() });
  const screen = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
  const serialize = new SerializeAddon();
  screen.loadAddon(serialize);
  const id = randomBytes(6).toString("hex");
  const shell: Shell = { info: { id, cwd: dir, createdAt: new Date().toISOString() }, proc, screen, serialize, clients: new Set() };
  shells.set(id, shell);
  screen.onTitleChange((title) => { shell.info.title = title || undefined; });
  proc.onData((d) => {
    screen.write(d);
    for (const c of shell.clients) c.live ? send(c, { t: "o", d }) : c.held.push(d);
  });
  proc.onExit(({ exitCode, signal }) => {
    log(`shell ${id} (pid ${proc.pid}) ended: ${signal ? `signal ${signal}` : `exit ${exitCode}`}`);
    shells.delete(id);
    for (const c of shell.clients) { send(c, { t: "x", code: exitCode, ...(signal ? { signal } : {}) }); c.socket.end(); }
    screen.dispose();
    if (!shells.size) quietSince = Date.now();
  });
  log(`shell ${id} (pid ${proc.pid}) in ${dir}`);
  return shell;
}

/**
 * Hooks a window up to a shell. Output that arrives before the headless screen has caught up is
 * held, then sent after the screen, so the window misses nothing and sees nothing twice.
 */
function attach(shell: Shell, socket: Socket, want?: { cols: number; rows: number }): Client {
  const client: Client = { socket, live: false, held: [] };
  shell.clients.add(client);
  if (want) resize(shell, want.cols, want.rows);
  send(client, { t: "hello", shell: view(shell) });
  shell.screen.write("", () => {
    send(client, { t: "screen", d: shell.serialize.serialize({ scrollback: SCROLLBACK }) });
    for (const d of client.held) send(client, { t: "o", d });
    client.held = [];
    client.live = true;
  });
  return client;
}

function resize(shell: Shell, cols: number, rows: number): void {
  if (shell.proc.cols === cols && shell.proc.rows === rows) return;
  try { shell.proc.resize(cols, rows); } catch {}
  shell.screen.resize(cols, rows);
}

function end(shell: Shell): void {
  // The shell passes the hangup on to its jobs, as closing a terminal window does.
  try { process.kill(shell.proc.pid, "SIGHUP"); } catch {}
  setTimeout(() => { if (shells.has(shell.info.id)) try { process.kill(shell.proc.pid, "SIGKILL"); } catch {} }, 3000).unref();
}

const sameToken = (given: unknown) => typeof given === "string" && given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));

const server = createServer((socket) => {
  sockets.add(socket);
  socket.setNoDelay(true);
  let client: Client | undefined;
  let shell: Shell | undefined;
  const reply = (msg: Out) => { if (!socket.destroyed) socket.end(line(msg)); };
  const read = lines((msg: any) => {
    if (!shell) {
      const hello = msg as Hello;
      if (!sameToken(hello.token)) return void socket.destroy();
      switch (hello.op) {
        case "list": return reply({ t: "list", shells: [...shells.values()].map(view) });
        case "end": {
          const s = shells.get(hello.id);
          if (s) end(s);
          return reply(s ? { t: "ok" } : { t: "error", error: "That shell has already ended" });
        }
        case "open": case "attach": {
          const want = size(hello.cols, hello.rows) ?? { cols: 80, rows: 24 };
          try {
            shell = hello.op === "open" ? open(String(hello.cwd ?? HOME), want.cols, want.rows) : shells.get(hello.id);
          } catch (e: any) { return reply({ t: "error", error: e.message }); }
          if (!shell) return reply({ t: "error", error: "That shell has ended" });
          client = attach(shell, socket, want);
          return;
        }
        default: return void socket.destroy();
      }
    }
    const input = msg as In;
    if (input.t === "i" && typeof input.d === "string") shell.proc.write(input.d);
    else if (input.t === "r") { const s = size(input.cols, input.rows); if (s) resize(shell, s.cols, s.rows); }
  });
  socket.on("data", (chunk: Buffer) => { try { read(chunk); } catch { socket.destroy(); } });
  socket.on("close", () => {
    sockets.delete(socket);
    if (client && shell) shell.clients.delete(client);
    if (!sockets.size) quietSince = Date.now();
  });
  socket.on("error", () => {});
});

let stopping = false;
function stop(why: string): void {
  if (stopping) return;
  stopping = true;
  log(`stopping: ${why}`);
  try { if (JSON.parse(readFileSync(SHELLS_FILE, "utf8")).pid === process.pid) rmSync(SHELLS_FILE, { force: true }); } catch {}
  for (const s of shells.values()) end(s);
  server.close();
  const until = Date.now() + 4000;
  const wait = setInterval(() => { if (!shells.size || Date.now() > until) { clearInterval(wait); process.exit(0); } }, 100);
}

server.listen(0, "127.0.0.1", async () => {
  const address = server.address();
  if (!address || typeof address === "string") return stop("no port to listen on");
  const { stdout } = await run("ps", ["-o", "lstart=", "-p", String(process.pid)]).catch(() => ({ stdout: "" }));
  const tmp = `${SHELLS_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pid: process.pid, started: stdout.trim(), port: address.port, token }, null, 2), { mode: 0o600 });
  renameSync(tmp, SHELLS_FILE);
  log(`listening on port ${address.port}`);
});

setInterval(() => {
  if (!shells.size && !sockets.size && Date.now() - quietSince >= IDLE_MS) stop("no shells left");
}, 5000).unref();

for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => stop(sig));
process.on("SIGHUP", () => {});
