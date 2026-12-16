// Copilot updates itself by rewriting its own executable. Computer Use's helper checks the runtime
// that asks for it against that file, and once the file has changed under a running runtime the
// check fails (host_unverified). The helper then asks the user to approve "node" on every connection
// and doesn't remember the answer. So the runtime runs from a private copy that nothing rewrites.
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/** Copies `bin` into `dir`/<hash of its content>/copilot, unless that copy is there already, and returns its path. */
export function pinLoader(bin: string, dir: string): string {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.copy-${process.pid}`);
  // A clone costs no space on APFS, and later changes to the original don't reach it.
  copyFileSync(realpathSync(bin), tmp, constants.COPYFILE_FICLONE);
  try {
    // Hashing the copy rather than the original names it by what it really holds, even if the
    // original was being rewritten as it was copied.
    const folder = join(dir, hashFile(tmp).slice(0, 16));
    // The helper also wants the executable to be named copilot, so each copy gets its own folder.
    const copy = join(folder, "copilot");
    if (!exists(copy)) {
      mkdirSync(folder, { recursive: true });
      chmodSync(tmp, 0o755);
      renameSync(tmp, copy);
    }
    return copy;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Removes copies no running process uses, other than `keep` and ones made in the last minute. */
export function pruneLoaders(dir: string, keep: string, running: string[]): void {
  for (const name of readdirSync(dir)) {
    const folder = join(dir, name);
    const copy = join(folder, "copilot");
    if (copy === keep || running.includes(copy)) continue;
    try {
      if (Date.now() - statSync(folder).mtimeMs < 60_000) continue;
      rmSync(folder, { recursive: true, force: true });
    } catch {}
  }
}

function hashFile(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(4 << 20);
    for (let n; (n = readSync(fd, buf)) > 0;) hash.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function exists(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}
