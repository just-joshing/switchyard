import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

// A minimal WebSocket server for pushing events to the page. Browsers cap ordinary HTTP/1.1
// connections at six per host, so a few windows each holding an EventSource can leave none for
// requests; WebSockets have their own, much larger, budget. Only text frames go out. From the
// browser, close and ping are acted on, and text frames only where the caller takes them (the
// Shell panel's keystrokes).
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface Socket {
  send(text: string): void;
  close(): void;
  onClose(fn: () => void): void;
  /** Bytes queued to the browser and not yet sent. */
  buffered(): number;
  onDrain(fn: () => void): void;
}

/** The longest text frame taken from the browser, which fits a large paste. */
const MAX_TEXT = 1 << 20;

export function accept(req: IncomingMessage, socket: Duplex, onText?: (text: string) => void): Socket | undefined {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || req.headers.upgrade?.toLowerCase() !== "websocket") {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const digest = createHash("sha1").update(key + GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${digest}\r\n\r\n`);
  (socket as any).setTimeout?.(0);
  (socket as any).setNoDelay?.(true);

  let open = true;
  const closers: (() => void)[] = [];
  const finish = () => {
    if (!open) return;
    open = false;
    for (const fn of closers) fn();
  };
  const frame = (opcode: number, body: Buffer) => {
    if (!open || socket.destroyed) return;
    const n = body.length;
    const head = n < 126 ? Buffer.from([0x80 | opcode, n])
      : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    socket.write(Buffer.concat([head, body]));
  };

  // Client frames are always masked. Only whole frames are handled; partial ones wait for more bytes.
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0] & 15;
      let len = pending[1] & 127;
      let at = 2;
      if (len === 126) { if (pending.length < 4) return; len = pending.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (pending.length < 10) return; len = Number(pending.readBigUInt64BE(2)); at = 10; }
      // Control frames can't exceed 125 bytes. Whole text frames are taken only where the caller reads
      // them; anything bigger than its limit is refused rather than buffered.
      const text = opcode === 1 && !!onText && (pending[0] & 0x80) !== 0;
      if (len > (text ? MAX_TEXT : 125)) { socket.destroy(); finish(); return; }
      const masked = (pending[1] & 128) !== 0;
      const end = at + (masked ? 4 : 0) + len;
      if (pending.length < end) return;
      const mask = masked ? pending.subarray(at, at + 4) : undefined;
      const body = Buffer.from(pending.subarray(end - len, end));
      if (mask) for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      pending = pending.subarray(end);
      if (opcode === 8) { frame(8, body.subarray(0, 2)); socket.end(); finish(); return; }
      if (opcode === 9) frame(10, body);
      if (text) onText!(body.toString("utf8"));
      if (!open) return;
    }
  });
  socket.on("close", finish);
  socket.on("error", () => { socket.destroy(); finish(); });

  return {
    send: (text) => frame(1, Buffer.from(text)),
    close: () => { frame(8, Buffer.alloc(0)); socket.end(); finish(); },
    onClose: (fn) => { closers.push(fn); },
    buffered: () => socket.writableLength,
    onDrain: (fn) => { socket.on("drain", fn); },
  };
}
