// Local files a session's messages name, so the thread can preview or open them. A session may only
// reach a path its own transcript mentions, the way a canvas only serves the images it lists.
import { open, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize } from "node:path";
import { HOME } from "./paths.ts";
import { IMAGE_TYPES } from "./choices.ts";
import { VIDEO_TYPES } from "./page.ts";

export type FileKind = "image" | "video" | "pdf" | "html" | "markdown" | "text" | "other" | "folder";
export interface FileInfo { path: string; kind: FileKind; size: number }

// Bigger text files open in their own app instead; a preview this long is no use anyway.
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_PATHS = 100;
const SNIFF_BYTES = 8192;

const MARKDOWN = new Set([".md", ".markdown", ".mdx"]);
const HTML = new Set([".html", ".htm"]);

/** The absolute path a written path names: `~/x` is in the home folder. Undefined if it isn't absolute. */
export function resolve(written: string): string | undefined {
  const p = written.startsWith("~/") ? join(HOME, written.slice(2)) : written;
  return isAbsolute(p) ? normalize(p) : undefined;
}

/** Whether any of the texts names the path as written, so the path isn't a guess at some other file. */
export function mentioned(texts: string[], written: string): boolean {
  return written.length > 1 && texts.some((t) => t.includes(written));
}

/** How the viewer shows a file, from its extension, or from its first bytes when the extension says nothing. */
export function kindOf(path: string, head?: Buffer): FileKind {
  const ext = extname(path).toLowerCase();
  if (IMAGE_TYPES[ext] || ext === ".svg") return "image";
  if (VIDEO_TYPES[ext]) return "video";
  if (ext === ".pdf") return "pdf";
  if (HTML.has(ext)) return "html";
  if (MARKDOWN.has(ext)) return "markdown";
  return head && !head.includes(0) ? "text" : "other";
}

export const CONTENT_TYPES: Partial<Record<FileKind, string>> = {
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  markdown: "text/plain; charset=utf-8",
  text: "text/plain; charset=utf-8",
};

export function contentType(path: string, kind: FileKind): string {
  const ext = extname(path).toLowerCase();
  if (kind === "image") return ext === ".svg" ? "image/svg+xml" : IMAGE_TYPES[ext];
  if (kind === "video") return VIDEO_TYPES[ext];
  return CONTENT_TYPES[kind] ?? "application/octet-stream";
}

/** What each mentioned path is, for the ones that exist; anything else stays plain text in the thread. */
export async function describe(texts: string[], written: string[]): Promise<FileInfo[]> {
  const out: FileInfo[] = [];
  for (const w of [...new Set(written)].slice(0, MAX_PATHS)) {
    const info = await lookup(texts, w);
    if (info) out.push({ path: info.path, kind: info.kind, size: info.size });
  }
  return out;
}

/** One mentioned path, resolved and described, or undefined if it isn't mentioned or isn't there. */
export async function lookup(texts: string[], written: string): Promise<(FileInfo & { abs: string }) | undefined> {
  const abs = resolve(written);
  if (!abs || !mentioned(texts, written)) return undefined;
  const s = await stat(abs).catch(() => undefined);
  if (!s) return undefined;
  if (s.isDirectory()) return { path: written, abs, kind: "folder", size: 0 };
  if (!s.isFile()) return undefined;
  const head = kindOf(abs) === "other" && s.size <= MAX_TEXT_BYTES ? await firstBytes(abs) : undefined;
  return { path: written, abs, kind: kindOf(abs, head), size: s.size };
}

async function firstBytes(path: string): Promise<Buffer | undefined> {
  const fh = await open(path, "r").catch(() => undefined);
  if (!fh) return undefined;
  try {
    const buf = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await fh.read(buf, 0, SNIFF_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
