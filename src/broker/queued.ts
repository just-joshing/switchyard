// The pictures of a new session's first message while it waits for memory to start, kept on disk
// beside the message (queuedStart in store.ts) so a broker restart still sends them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Image } from "./models.ts";
import { STATE_DIR } from "./paths.ts";

const dir = () => join(STATE_DIR, "queued");
const file = (id: string) => join(dir(), `${id}.json`);

export function keepPictures(id: string, images: Image[]): void {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(file(id), JSON.stringify(images), { mode: 0o600 });
}

/** The kept pictures, or none if they were never kept or can't be read. */
export function keptPictures(id: string): Image[] {
  try { return JSON.parse(readFileSync(file(id), "utf8")); } catch { return []; }
}

export const dropPictures = (id: string) => rmSync(file(id), { force: true });
