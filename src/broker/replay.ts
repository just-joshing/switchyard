// Rebuilding transcripts from a session's events.jsonl. Those files grow to hundreds of MB and a
// full replay of one takes seconds, while a read-only view asks again every few seconds. So the
// last few replays are kept and only the bytes appended since are read on the next ask.
import { createReadStream, existsSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { apply, emptyTranscript, messageImages, type ImageRef, type Transcript } from "./transcript.ts";

/** Rebuilds a transcript from the whole file. The result is the caller's to change. */
export async function replay(file: string): Promise<Transcript> {
  const t = emptyTranscript("parked");
  if (!existsSync(file)) return t;
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) applyLine(t, line);
  return t;
}

function applyLine(t: Transcript, line: string): void {
  if (!line) return;
  try { apply(t, JSON.parse(line)); } catch {}
}

const CHUNK = 8 << 20;

interface Entry { t: Transcript; size: number; mtimeMs: number; tail: Buffer }

/**
 * Transcripts shared between readers, so callers must not change them. `rev` changes whenever
 * the file does, so a reader can tell it already has the latest.
 */
export class ReplayCache {
  private entries = new Map<string, Entry>();
  private readonly keep: number;

  constructor(keep = 4) {
    this.keep = keep;
  }

  async get(file: string): Promise<{ t: Transcript; rev: string }> {
    const s = await stat(file).catch(() => undefined);
    if (!s) return { t: emptyTranscript("parked"), rev: "none" };
    let e = this.entries.get(file);
    this.entries.delete(file);

    // A file that shrank, or changed without growing, was rewritten (a rewind does that), so the
    // appended-bytes shortcut no longer holds.
    const rewritten = e && (s.size < e.size || (s.size === e.size && s.mtimeMs !== e.mtimeMs));
    if (!e || rewritten) e = { t: emptyTranscript("parked"), size: 0, mtimeMs: s.mtimeMs, tail: Buffer.alloc(0) };
    if (s.size > e.size) await this.readOn(file, e, s.size, s.mtimeMs);

    this.entries.set(file, e);
    if (this.entries.size > this.keep) this.entries.delete(this.entries.keys().next().value!);
    return { t: e.t, rev: `${e.size}:${e.mtimeMs}` };
  }

  /** Applies the file's bytes from where the entry stopped up to `size`, a chunk at a time. */
  private async readOn(file: string, e: Entry, size: number, mtimeMs: number): Promise<void> {
    const fh = await open(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, size - e.size));
      while (e.size < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - e.size), e.size);
        if (!bytesRead) break;
        // A line still being written stays as bytes until its newline arrives, so it's never
        // applied half-written, and a character split across reads isn't decoded in halves.
        const chunk = Buffer.concat([e.tail, buf.subarray(0, bytesRead)]);
        const end = chunk.lastIndexOf(0x0a);
        for (const line of chunk.subarray(0, end + 1).toString("utf8").split("\n")) applyLine(e.t, line);
        e.tail = Buffer.from(chunk.subarray(end + 1));
        e.size += bytesRead;
      }
      e.mtimeMs = mtimeMs;
    } finally {
      await fh.close();
    }
  }
}

/**
 * The bytes of image `n` on user message `itemId`, read from the session's log: from the message,
 * or from the binary asset that holds them. Looked up by asset alone when the message isn't found.
 */
export async function readImage(file: string, itemId: string, n: number, ref: ImageRef): Promise<{ mimeType: string; data: string } | undefined> {
  if (!existsSync(file)) return undefined;
  let assetId = ref.assetId;
  for await (const line of lines(file)) {
    if (!line.includes(itemId) || !line.includes('"user.message"')) continue;
    const e = parse(line);
    if (e?.id !== itemId) continue;
    const a = messageImages(e.data)[n];
    if (typeof a?.data === "string") return { mimeType: a.mimeType, data: a.data };
    assetId = a?.assetId ?? assetId;
    break;
  }
  if (!assetId) return undefined;
  for await (const line of lines(file)) {
    if (!line.includes(assetId) || !line.includes('"session.binary_asset"')) continue;
    const d = parse(line)?.data;
    if (d?.assetId === assetId && typeof d.data === "string") return { mimeType: d.mimeType ?? ref.mimeType, data: d.data };
  }
  return undefined;
}

const lines = (file: string) => createInterface({ input: createReadStream(file), crlfDelay: Infinity });
const parse = (line: string): any => { try { return JSON.parse(line); } catch { return undefined; } };
