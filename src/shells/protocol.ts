// How the broker and the shell server (main.ts) talk: one JSON object per line, both ways, over a
// loopback TCP connection. The first line the broker sends carries the token from SHELLS_FILE and
// says what the connection is for. An `open` or `attach` connection then stays open as one
// window's view of one shell.
import { StringDecoder } from "node:string_decoder";

export interface ShellInfo {
  id: string;
  cwd: string;
  /** The title the shell or a program in it last set, if any. */
  title?: string;
  createdAt: string;
  /** Windows watching it right now. */
  clients: number;
}

export type Hello =
  | { token: string; op: "list" }
  | { token: string; op: "end"; id: string }
  | { token: string; op: "open"; cwd: string; cols: number; rows: number }
  | { token: string; op: "attach"; id: string; cols: number; rows: number };

/** From the server: the shell attached, its screen so far, more output, and how it ended. */
export type Out =
  | { t: "hello"; shell: ShellInfo }
  | { t: "screen"; d: string }
  | { t: "o"; d: string }
  | { t: "x"; code: number; signal?: number }
  | { t: "list"; shells: ShellInfo[] }
  | { t: "ok" }
  | { t: "error"; error: string };

/** From a window: keystrokes and pastes, or its new size. */
export type In = { t: "i"; d: string } | { t: "r"; cols: number; rows: number };

/** Splits a byte stream into lines of JSON. More than `max` characters without a newline ends the stream. */
export function lines(onLine: (msg: any) => void, max = 4 << 20): (chunk: Buffer) => void {
  const text = new StringDecoder("utf8");
  let buf = "";
  return (chunk) => {
    buf += text.write(chunk);
    for (let at = buf.indexOf("\n"); at >= 0; at = buf.indexOf("\n")) {
      const one = buf.slice(0, at);
      buf = buf.slice(at + 1);
      if (one.trim()) onLine(JSON.parse(one));
    }
    if (buf.length > max) throw new Error("line too long");
  };
}

export const line = (msg: unknown) => `${JSON.stringify(msg)}\n`;

/** A terminal size a window may ask for, or undefined. */
export function size(cols: unknown, rows: unknown): { cols: number; rows: number } | undefined {
  const c = Number(cols), r = Number(rows);
  if (!Number.isInteger(c) || !Number.isInteger(r) || c < 2 || r < 1 || c > 1000 || r > 500) return undefined;
  return { cols: c, rows: r };
}
