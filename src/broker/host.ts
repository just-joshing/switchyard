// Finds the runtime host (src/host/main.ts) or starts one, and connects the broker's SDK client to
// it. The host outlives the broker, so a broker that restarts finds the runtime it used before,
// with every session still open, and attaches to it again.
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { HOST_DIR, HOST_FILE, OLD_HOST_FILE, SRC, STATE_DIR } from "./paths.ts";
import { alive, descendants, detachedShells, killAll, processTable } from "./resources.ts";
import { sdk, type CopilotClient } from "./sdk.ts";
import { fingerprint, linkedCli, newestCli } from "./updates.ts";

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface HostInfo {
  pid: number;
  /** When the host started, as `ps` shows it, so a PID the system has since reused isn't mistaken for it. */
  started: string;
  runtimePid?: number;
  port: number;
  token: string;
  /** The Copilot CLI version whose SDK the broker that started it used. */
  cli?: string;
  /** A fingerprint of the host's own code when it started. */
  code?: string;
  /** Leaves detached shell commands running when it stops; older hosts kill them. */
  sparesDetached?: boolean;
}

type ClientOptions = Omit<ConstructorParameters<typeof sdk.CopilotClient>[0], "runtime">;

const isHostInfo = (info: any): info is HostInfo => Number.isInteger(info?.pid) && Number.isInteger(info?.port) && typeof info?.token === "string";

export function readHostFile(file = HOST_FILE): HostInfo | undefined {
  try {
    const info = JSON.parse(readFileSync(file, "utf8"));
    return isHostInfo(info) ? info : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts being retired in handovers, oldest first. An older broker wrote a single host, not a list. */
export function readOldHosts(file = OLD_HOST_FILE): HostInfo[] {
  try {
    const found = JSON.parse(readFileSync(file, "utf8"));
    return (Array.isArray(found) ? found : [found]).filter(isHostInfo);
  } catch {
    return [];
  }
}

function writeOldHosts(hosts: HostInfo[]): void {
  if (!hosts.length) return void rmSync(OLD_HOST_FILE, { force: true });
  writeFileSync(`${OLD_HOST_FILE}.tmp`, JSON.stringify(hosts, null, 2), { mode: 0o600 });
  renameSync(`${OLD_HOST_FILE}.tmp`, OLD_HOST_FILE);
}

/** Whether `info` still describes a running host: same PID, same start time, running the host's code. */
export async function isHost(info: HostInfo): Promise<boolean> {
  if (!alive(info.pid)) return false;
  const ps = (field: string) => run("ps", ["-o", `${field}=`, "-p", String(info.pid)]).then((r) => r.stdout.trim(), () => "");
  const [started, command] = await Promise.all([ps("lstart"), ps("command")]);
  return !!info.started && started === info.started && /\/src\/host\/main\.ts\b/.test(command);
}

/**
 * Connects to the host this state folder records, or replaces it with a new one if it doesn't
 * answer. `adopted` says the runtime was already running, with whatever sessions it had open.
 */
export async function connectHost(options: ClientOptions, env: Record<string, string | undefined>): Promise<{ client: CopilotClient; host: HostInfo; adopted: boolean }> {
  const found = readHostFile();
  if (found && (await isHost(found))) {
    const a = await attach(found, options);
    if ("client" in a) return { client: a.client, host: found, adopted: true };
    // One that answers with an error still has the sessions, so it's left for the next try.
    if (a.answered) throw new Error(`the runtime host (pid ${found.pid}) refused this broker: ${a.error}`);
    console.error(`switchyard: the runtime host (pid ${found.pid}) isn't answering (${a.error}); replacing it`);
    await stopHost(found);
  } else if (found) {
    rmSync(HOST_FILE, { force: true });
  }
  const host = await startHost(env);
  const a = await attach(host, options);
  if (!("client" in a)) {
    await stopHost(host);
    throw new Error(`couldn't connect to the runtime host (${a.error}); see ${join(STATE_DIR, "host.log")}`);
  }
  return { client: a.client, host, adopted: false };
}

/**
 * Connects to the hosts being retired in handovers that are still running. One that's gone, or
 * doesn't answer, is cleaned up, and the sessions it had resume from disk.
 */
export async function connectOldHosts(options: ClientOptions): Promise<{ client: CopilotClient; host: HostInfo }[]> {
  const connected: { client: CopilotClient; host: HostInfo }[] = [];
  for (const found of readOldHosts()) {
    if (!(await isHost(found))) continue;
    const a = await attach(found, options);
    if ("client" in a) { connected.push({ client: a.client, host: found }); continue; }
    console.error(`switchyard: the old runtime host (pid ${found.pid}) isn't answering (${a.error}); stopping it`);
    await stopHost(found);
  }
  writeOldHosts(connected.map((o) => o.host));
  return connected;
}

/**
 * Starts a host for a handover: the current one is recorded as the old host, and the new one takes
 * its place as the host a broker attaches to. Neither is attached here; the next broker does that.
 */
export async function startNextHost(current: HostInfo, env: Record<string, string | undefined>): Promise<HostInfo> {
  const before = readOldHosts();
  writeOldHosts([...before.filter((h) => h.pid !== current.pid), current]);
  try {
    return await startHost(env, newestCli());
  } catch (e) {
    // The current host is still the one to attach to.
    writeFileSync(HOST_FILE, JSON.stringify(current, null, 2), { mode: 0o600 });
    writeOldHosts(before);
    throw e;
  }
}

/** Connects a client; `answered` says a failure came back from the host rather than from not reaching it. */
async function attach(info: HostInfo, options: ClientOptions): Promise<{ client: CopilotClient } | { error: string; answered: boolean }> {
  const client = new sdk.CopilotClient({ ...options, runtime: sdk.RuntimeConnection.forTcp("127.0.0.1", info.port, { connectionToken: info.token }) } as any);
  const ready = client.start().then(() => client.ping("attach")).then(() => undefined, (e: any) => e);
  const failed = await Promise.race([ready, sleep(20_000).then(() => new Error("no answer in 20 seconds"))]);
  if (!failed) return { client };
  await client.forceStop().catch(() => {});
  // A JSON-RPC error reply has a numeric code; a socket error's code is a string like ECONNREFUSED.
  const answered = typeof failed?.code === "number";
  return { error: String(failed?.message ?? failed), answered };
}

/** Starts a host in its own session, so it isn't stopped with the broker's process group. */
async function startHost(env: Record<string, string | undefined>, cli = linkedCli()): Promise<HostInfo> {
  const log = openSync(join(STATE_DIR, "host.log"), "a");
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(HOST_DIR, "main.ts")], {
    cwd: SRC,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...env, SWITCHYARD_CLI: cli, SWITCHYARD_HOST_CODE: fingerprint(HOST_DIR) },
  });
  closeSync(log);
  child.unref();
  let exited = false;
  child.on("exit", () => { exited = true; });
  for (let waited = 0; waited < 30_000 && !exited; waited += 100) {
    const info = readHostFile();
    if (info && info.pid === child.pid) return info;
    await sleep(100);
  }
  if (!exited && child.pid) await killAll([child.pid]);
  throw new Error(`the runtime host didn't start; see ${join(STATE_DIR, "host.log")}`);
}

/**
 * Stops a host, which stops its runtime; anything of theirs still running after a grace period is
 * killed, except detached shell commands, which are meant to outlive the runtime.
 */
export async function stopHost(info: HostInfo): Promise<void> {
  const [table, detached] = await Promise.all([processTable().catch(() => []), detachedShells()]);
  const tree = [info.pid, ...descendants(table, info.pid, detached)];
  try { process.kill(info.pid, "SIGTERM"); } catch {}
  for (let waited = 0; waited < 8000 && alive(info.pid); waited += 100) await sleep(100);
  await killAll(tree.filter(alive), 1000);
  if (readHostFile()?.pid === info.pid) rmSync(HOST_FILE, { force: true });
  const old = readOldHosts();
  if (old.some((h) => h.pid === info.pid)) writeOldHosts(old.filter((h) => h.pid !== info.pid));
}
