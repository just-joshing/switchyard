// The runtime host's routing, kept free of I/O so it can be tested. The host holds the Copilot
// runtime's one JSON-RPC connection for as long as the runtime lives, and passes it through to
// whichever broker is attached. The runtime ends a session when the connection that opened it
// closes, so a broker connected to the runtime directly would end every session by restarting.
//
// Requests the runtime makes of the broker (ask_user, plan approval) and events asking it to act
// (permission.requested, elicitation.requested) stay open here until answered. A broker that
// attaches later and resumes the session gets them again, so a question open across a restart can
// still be answered. The broker's own request ids are renumbered, so a new broker's ids can't
// collide with an earlier one's whose replies are still on their way.

export interface Message {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: any;
  result?: any;
  error?: any;
}

/** Splits a byte stream into JSON-RPC messages framed with Content-Length headers. */
export function frames(onMessage: (msg: Message) => void): (chunk: Buffer) => void {
  let buf: Buffer = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString("latin1"))?.[1] ?? NaN);
      if (!Number.isFinite(len)) throw new Error("a JSON-RPC frame without Content-Length");
      if (buf.length < end + 4 + len) return;
      const body = buf.subarray(end + 4, end + 4 + len).toString("utf8");
      buf = buf.subarray(end + 4 + len);
      onMessage(JSON.parse(body));
    }
  };
}

export function frame(msg: Message): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "latin1"), body]);
}

const hasId = (m: Message) => m.id !== undefined && m.id !== null;
const isRequest = (m: Message) => typeof m.method === "string" && hasId(m);
const isNotification = (m: Message) => typeof m.method === "string" && !hasId(m);

/** An event that asks the client to act, or settles one, keyed by the requestId both carry. */
function asking(e: any): { requestId: string; open: boolean } | undefined {
  const requestId = e?.data?.requestId;
  if (typeof requestId !== "string" || typeof e.type !== "string") return undefined;
  if (/\.(completed|cancelled)$/.test(e.type)) return { requestId, open: false };
  if (/\.requested$|_required$|^command\.execute$/.test(e.type)) return { requestId, open: true };
  return undefined;
}

interface Held { msg: Message; sessionId?: string; sentTo?: Broker }

/**
 * Setup the SDK sends when it connects, which the runtime takes once per connection: it refuses to
 * set built-in plugins again while sessions are open. The runtime has had one client all along, so
 * later brokers get the first broker's answer instead.
 */
const ONCE = new Set(["connect", "plugins.builtin.set"]);

export class Broker {
  authed = false;
  /** Sessions this broker has created or resumed, so requests for them can reach it. */
  readonly sessions = new Set<string>();
  readonly send: (msg: Message) => void;
  readonly close: () => void;
  constructor(send: (msg: Message) => void, close: () => void) {
    this.send = send;
    this.close = close;
  }
}

export class Relay {
  private broker?: Broker;
  private nextId = 1;
  /** The broker's requests in flight to the runtime, by the id the runtime saw. */
  private relayed = new Map<number, { broker: Broker; id: Message["id"]; method: string; sessionId?: string }>();
  /** The runtime's requests no broker has answered yet, by the runtime's id. */
  private requests = new Map<Message["id"], Held>();
  /** Events asking for an answer that hasn't come yet, by requestId. */
  private events = new Map<string, Held>();
  /** The runtime's answers to the setup in ONCE, by method. */
  private setup = new Map<string, unknown>();
  /** Sessions in a turn, from its start until the session goes idle. */
  private turns = new Set<string>();
  private detachedAt: number;
  private readonly toRuntime: (msg: Message) => void;
  private readonly token: string;

  constructor(toRuntime: (msg: Message) => void, token: string, now = Date.now()) {
    this.toRuntime = toRuntime;
    this.token = token;
    this.detachedAt = now;
  }

  /** A new broker replaces any attached one, so a broker that hung can't lock the next one out. */
  attach(send: (msg: Message) => void, close: () => void): Broker {
    const old = this.broker;
    const b = new Broker(send, close);
    this.broker = b;
    old?.close();
    return b;
  }

  detach(b: Broker, now = Date.now()): void {
    if (this.broker !== b) return;
    this.broker = undefined;
    this.detachedAt = now;
  }

  /** How long no broker has been attached, in ms; 0 while one is. */
  unattendedFor(now = Date.now()): number {
    return this.broker ? 0 : now - this.detachedAt;
  }

  /** Sessions in a turn that aren't just waiting for someone to answer them. */
  working(): string[] {
    const waiting = new Set([...this.requests.values(), ...this.events.values()].map((h) => h.sessionId));
    return [...this.turns].filter((id) => !waiting.has(id));
  }

  fromBroker(b: Broker, msg: Message): void {
    if (this.broker !== b) return;
    if (!b.authed) {
      if (msg.method !== "connect" || !isRequest(msg)) return b.close();
      if (msg.params?.token !== this.token) {
        b.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "wrong connection token" } });
        return b.close();
      }
      b.authed = true;
      // The runtime's side of the connection has no token, so the broker's isn't passed on.
      msg = { ...msg, params: { ...msg.params, token: undefined } };
    }

    if (isRequest(msg) && this.setup.has(msg.method!)) {
      b.send({ jsonrpc: "2.0", id: msg.id, result: this.setup.get(msg.method!) });
    } else if (isRequest(msg)) {
      const id = this.nextId++;
      const sessionId = typeof msg.params?.sessionId === "string" ? msg.params.sessionId : undefined;
      // Marked before the runtime replies, since it can ask about a session while opening it.
      if (sessionId && (msg.method === "session.create" || msg.method === "session.resume")) b.sessions.add(sessionId);
      this.relayed.set(id, { broker: b, id: msg.id, method: msg.method!, sessionId });
      this.toRuntime({ ...msg, id });
    } else if (isNotification(msg)) {
      this.toRuntime(msg);
    } else {
      this.requests.delete(msg.id);
      this.toRuntime(msg);
    }
  }

  fromRuntime(msg: Message): void {
    if (isRequest(msg)) {
      const held: Held = { msg, sessionId: msg.params?.sessionId };
      this.requests.set(msg.id, held);
      this.offer(held);
    } else if (isNotification(msg)) {
      this.track(msg);
      if (this.broker?.authed) this.broker.send(msg);
    } else {
      const r = this.relayed.get(msg.id as number);
      if (!r) return;
      this.relayed.delete(msg.id as number);
      if (ONCE.has(r.method) && "result" in msg) this.setup.set(r.method, msg.result);
      // The broker that asked is gone; the one attached now never sent this id.
      if (r.broker !== this.broker) return;
      r.broker.send({ ...msg, id: r.id });
      const sessionId = msg.result?.sessionId ?? r.sessionId;
      if (msg.result && sessionId && (r.method === "session.create" || r.method === "session.resume")) {
        r.broker.sessions.add(sessionId);
        // The broker's SDK has the session now, so whatever it missed can be asked again.
        for (const held of [...this.events.values(), ...this.requests.values()]) if (held.sessionId === sessionId) this.offer(held);
      }
    }
  }

  /** Sends a held message to the attached broker once it has the session, and only once. */
  private offer(held: Held): void {
    const b = this.broker;
    if (!b?.authed || held.sentTo === b) return;
    if (held.sessionId && !b.sessions.has(held.sessionId)) return;
    held.sentTo = b;
    b.send(held.msg);
  }

  private track(msg: Message): void {
    const e = msg.method === "session.event" ? msg.params?.event : undefined;
    const sessionId = msg.params?.sessionId;
    if (!e || typeof sessionId !== "string") return;
    if (!e.agentId && e.type === "assistant.turn_start") this.turns.add(sessionId);
    if (!e.agentId && e.type === "session.idle") this.turns.delete(sessionId);
    if (e.type === "session.shutdown") {
      this.turns.delete(sessionId);
      for (const map of [this.events, this.requests] as Map<unknown, Held>[]) for (const [k, h] of map) if (h.sessionId === sessionId) map.delete(k);
      return;
    }
    const a = asking(e);
    if (!a) return;
    if (!a.open) this.events.delete(a.requestId);
    // The notification itself goes to an attached broker, whose SDK holds it until the session is resumed.
    else this.events.set(a.requestId, { msg, sessionId, sentTo: this.broker?.authed ? this.broker : undefined });
  }
}
