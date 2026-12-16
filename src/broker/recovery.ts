// Noticing that the Copilot runtime has crashed, and carrying a message across its replacement.
import { alive } from "./resources.ts";

/**
 * Whether the runtime host or its runtime has exited. The host stops as soon as its runtime does
 * (see src/host/main.ts), so either PID going away means the runtime's sessions are gone.
 */
export function runtimeGone(host: { pid: number; runtimePid?: number }, isAlive: (pid: number) => boolean = alive): boolean {
  return !isAlive(host.pid) || (host.runtimePid !== undefined && !isAlive(host.runtimePid));
}

/**
 * Runs `attempt`, and once more if it failed because the runtime went away meanwhile. `recovered`
 * says whether that's why, once a replacement runtime is up.
 */
export async function acrossRecovery<T>(attempt: (retry: boolean) => Promise<T>, recovered: () => Promise<boolean>): Promise<T> {
  try {
    return await attempt(false);
  } catch (e) {
    if (!(await recovered())) throw e;
    return attempt(true);
  }
}
