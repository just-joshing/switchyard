// Secret requests: a local command (a wrapper around `op`) asks for one 1Password value in case nobody is
// at the Mac to approve `op`. Every Switchyard window on another device, a phone's over Tailscale,
// shows a card naming the session and the op:// reference (the Mac's own windows don't: 1Password
// asks there), and the user fills the value there, from their own
// password manager. The value goes back on the waiting command's own HTTP response and nowhere else:
// not to a session, a broadcast, a log or an error message. A request lives in memory only, is
// answered once, and expires.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const SECRET_TTL_MS = 5 * 60_000;
const MAX_OPEN = 20;
const MAX_BODY = 64 * 1024;
const REF = /^op:\/\/[^/\x00-\x1f]+(?:\/[^/\x00-\x1f]+){2,3}$/;
// no control or bidi-override characters, which could disguise what's asked for
const NAME = /^[^\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]{1,120}$/;

/** The vault, item and field names behind a reference that uses 1Password's ids. Display only. */
export interface SecretLabel { vault: string; item: string; field: string }

/** What a window shows for a request: never the value. */
export interface SecretRequestView {
  id: string;
  ref: string;
  sessionId?: string;
  /** Names the asker looked up, shown in place of the ref's ids; the ref is what gets filled. */
  label?: SecretLabel;
  /** The session's title when it was opened, or a note that no session was named. */
  title: string;
  expiresAt: number;
}

interface Open extends SecretRequestView {
  answer: (status: number, body: Record<string, unknown>) => void;
  timer: NodeJS.Timeout;
}

export class SecretRequests {
  private open = new Map<string, Open>();
  private readonly changed: (open: SecretRequestView[]) => void;
  private readonly ttl: number;

  constructor(changed: (open: SecretRequestView[]) => void, ttl = SECRET_TTL_MS) {
    this.changed = changed;
    this.ttl = ttl;
  }

  list(): SecretRequestView[] {
    return [...this.open.values()].map(({ id, ref, sessionId, label, title, expiresAt }) => ({ id, ref, sessionId, label, title, expiresAt }));
  }

  /** Set once a restart is waiting for the open requests, so new ones can't hold it off. */
  closing = false;

  /**
   * Opens a request and returns its id, or a reason it can't. `answer` is called exactly once: with
   * the value, or with why there is none (declined, expired, the asker went away).
   */
  request(ref: string, sessionId: string | undefined, title: string, answer: Open["answer"], label?: SecretLabel): string | { error: string; status?: number } {
    if (ref.length > 300 || !REF.test(ref)) return { error: "ref must be an op://vault/item/field reference" };
    if (this.closing) return { error: "Switchyard is restarting; ask again in a minute", status: 503 };
    if (this.open.size >= MAX_OPEN) return { error: "too many secret requests are open" };
    const id = randomBytes(18).toString("base64url");
    const timer = setTimeout(() => this.end(id, 408, { error: "nobody filled it in time" }), this.ttl);
    timer.unref();
    this.open.set(id, { id, ref, sessionId, label, title, expiresAt: Date.now() + this.ttl, answer, timer });
    this.changed(this.list());
    return id;
  }

  /** Delivers the value to whoever asked, if `id` is still open for this `ref`. Returns whether it was. */
  fill(id: string, ref: string, value: string): boolean {
    const r = this.open.get(id);
    if (!r || r.ref !== ref || r.expiresAt <= Date.now()) return false;
    this.end(id, 200, { value });
    return true;
  }

  decline(id: string): boolean {
    return this.end(id, 410, { error: "declined in Switchyard" });
  }

  /** The asker went away: drop its card. */
  abandon(id: string): void {
    this.end(id, 499, {});
  }

  private end(id: string, status: number, body: Record<string, unknown>): boolean {
    const r = this.open.get(id);
    if (!r) return false;
    this.open.delete(id);
    clearTimeout(r.timer);
    r.answer(status, body);
    this.changed(this.list());
    return true;
  }
}

/**
 * The secret-request API, handled before the server's general JSON parsing so a malformed body can't
 * end up quoted in an error (JSON.parse's message includes the text it failed on).
 *
 *   POST   /api/secret-requests          {ref, sessionId?, label?: {vault, item, field}}
 *                                                           from a local command only; answers once filled
 *   POST   /api/secret-requests/:id      {ref, value}       from a Switchyard window; 404 unless open
 *   DELETE /api/secret-requests/:id                         declines it
 *
 * The caller has already passed refuse(): local, or the Mac owner's own device over Tailscale Serve,
 * from Switchyard's origin, as JSON.
 */
export async function secretRoute(req: IncomingMessage, res: ServerResponse, parts: string[], requests: SecretRequests, opts: { local: boolean; title: (sessionId: string) => string | undefined }): Promise<void> {
  const id = parts[2];
  res.setHeader("cache-control", "no-store");
  if (req.method === "DELETE" && id && parts.length === 3) {
    return requests.decline(id) ? reply(res, 200, {}) : reply(res, 404, { error: "no such request" });
  }
  if (req.method !== "POST" || parts.length > 3) return reply(res, 404, { error: "not found" });
  const body = await readBody(req);
  if (!body) return reply(res, 400, { error: "send a JSON object" });
  if (id) {
    const value = body.value, ref = body.ref;
    if (typeof value !== "string" || !value || typeof ref !== "string") return reply(res, 400, { error: "send {ref, value}" });
    return requests.fill(id, ref, value) ? reply(res, 200, {}) : reply(res, 404, { error: "That request isn't open any more" });
  }
  // Only a command on this Mac may ask: not a browser page (they send Origin or Sec-Fetch-Site), and
  // not another device.
  if (!opts.local || req.headers.origin || req.headers["sec-fetch-site"]) return reply(res, 403, { error: "secret requests come from a command on this Mac" });
  const ref = String(body.ref ?? "");
  const sessionId = typeof body.sessionId === "string" && body.sessionId ? body.sessionId : undefined;
  const title = (sessionId && opts.title(sessionId)) || (sessionId ? `session ${sessionId.slice(0, 8)}` : "a command outside any session");
  if (res.closed || res.destroyed) return; // the asker hung up while its body was read
  let done = false;
  const opened = requests.request(ref, sessionId, title, (status, out) => { done = true; reply(res, status, out); }, secretLabel(body.label));
  if (typeof opened !== "string") return reply(res, opened.status ?? 400, { error: opened.error });
  res.on("close", () => { if (!done) requests.abandon(opened); });
}

/** A label the asker sent, or none if any name is missing, too long or has control characters. */
function secretLabel(v: unknown): SecretLabel | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { vault, item, field } = v as Record<string, unknown>;
  const ok = (x: unknown): x is string => typeof x === "string" && NAME.test(x);
  return ok(vault) && ok(item) && ok(field) ? { vault, item, field } : undefined;
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function reply(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
