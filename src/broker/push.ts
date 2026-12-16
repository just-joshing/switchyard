// Pushes to the user's phone through ntfy, so a session that needs them, or a secret card waiting to
// be filled, reaches them away from the Mac. ntfy.sh is a third party, so a push carries less than
// the Mac's notification: titles and the op:// reference's names, never a question's text or a value.
// The ntfy topic is the credential (anyone who knows it can read and post), so it lives in the login
// Keychain, not in Switchyard's state. Off unless turned on in Settings.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SecretRequestView } from "./secret-requests.ts";

export interface PushSettings {
  on: boolean;
}

export const DEFAULT_PUSH: PushSettings = { on: false };

const SERVER = "https://ntfy.sh";

/** Where the topic is kept: `security add-generic-password -s switchyard -a ntfy-topic -w`. */
export const KEYCHAIN = { service: "switchyard", account: "ntfy-topic" };

/** Touched the Mac this recently: they'll see the Mac's notification, so the phone stays still. */
export const AT_MAC_MS = 3 * 60_000;
/**
 * A secrets wrapper opens a card on every read, beside 1Password's own prompt, and at the Mac Touch ID
 * usually closes it within this long. A card still open after it, with the Mac untouched for as
 * long, goes to the phone; otherwise it's looked at again every SECRET_RECHECK_MS while it stays open.
 */
export const SECRET_WAIT_MS = 20_000;
export const SECRET_RECHECK_MS = 5_000;

export interface Notice {
  title: string;
  body: string;
  /** Opens this session when tapped. */
  sessionId?: string;
  /** 2 shows without a sound, 3 is ntfy's default, 4 buzzes harder. */
  priority: 2 | 3 | 4;
  tags?: string[];
}

export interface PushDeps {
  settings: () => PushSettings;
  topic: () => Promise<string | undefined>;
  idleMs: () => Promise<number | undefined>;
  /** Switchyard's address on the tailnet, like https://mac.tail1.ts.net, if it's served there. */
  base: () => Promise<string | undefined>;
  post: (url: string, body: string, headers: Record<string, string>) => Promise<{ ok: boolean; status: number }>;
}

export const verb = (kind: string): string =>
  kind === "waiting" ? "needs you" : kind === "failed" ? "failed" : kind === "result" ? "has a background result waiting" : "finished";

/** The phone's copy of an attention broadcast, worded as the Mac's notification is (see notify in app.ts) but without its text. */
export function attentionNotice(m: Record<string, any>, effortName: string | undefined): Notice {
  if (m.kind === "summary") return { title: `Switchyard: ${m.title}`, body: m.text ?? "", priority: m.silent ? 2 : 3 };
  return { title: `${effortName ?? "Switchyard"}: ${verb(m.kind)}`, body: m.title, sessionId: m.id, priority: m.silent ? 2 : 3 };
}

/** "Example › Search › API" from op://Example/Search/API. */
export const refNames = (ref: string): string => ref.replace(/^op:\/\//, "").split("/").join(" › ");

export function secretNotice(r: SecretRequestView, loud: boolean): Notice {
  return { title: "Switchyard: secret requested", body: `${r.title} asks for ${refNames(r.ref)}`, sessionId: r.sessionId, priority: loud ? 4 : 2, tags: ["key"] };
}

export class Push {
  private readonly deps: PushDeps;
  /** Open secret cards not pushed yet, each with its next look. */
  private waiting = new Map<string, NodeJS.Timeout>();
  private seen = new Set<string>();
  private warned = false;

  constructor(deps: PushDeps) {
    this.deps = deps;
  }

  /** Called with the open secret cards whenever they change. `loud` says whether one may buzz (see main.ts). */
  secrets(open: SecretRequestView[], loud: (r: SecretRequestView) => boolean): void {
    const ids = new Set(open.map((r) => r.id));
    for (const [id, timer] of this.waiting) if (!ids.has(id)) { clearTimeout(timer); this.waiting.delete(id); }
    for (const r of open) if (!this.seen.has(r.id)) this.look(r, loud, SECRET_WAIT_MS);
    this.seen = ids;
  }

  private look(r: SecretRequestView, loud: (r: SecretRequestView) => boolean, after: number): void {
    const timer = setTimeout(async () => {
      if (!this.waiting.has(r.id)) return;
      const idle = await this.deps.idleMs().catch(() => undefined);
      if (!this.waiting.has(r.id)) return;
      if (idle !== undefined && idle < SECRET_WAIT_MS) return this.look(r, loud, SECRET_RECHECK_MS);
      const sent = await this.send(secretNotice(r, loud(r)), { anyIdle: true, still: () => this.waiting.has(r.id) });
      if (!this.waiting.has(r.id)) return;
      // Not sent (off, no topic, ntfy down): try again while the card stays open.
      if (sent) this.waiting.delete(r.id);
      else this.look(r, loud, SECRET_RECHECK_MS);
    }, after);
    timer.unref();
    this.waiting.set(r.id, timer);
  }

  /**
   * Sends one notice, unless pushing is off or the user is at the Mac (`anyIdle` skips that check,
   * `force` skips both), or `still` says it's no longer wanted. Resolves to whether it went.
   */
  async send(n: Notice, opts: { force?: boolean; anyIdle?: boolean; still?: () => boolean } = {}): Promise<boolean> {
    const on = () => opts.force || this.deps.settings().on;
    if (!on()) return false;
    try {
      if (!opts.force && !opts.anyIdle) {
        const idle = await this.deps.idleMs();
        if (idle !== undefined && idle < AT_MAC_MS) return false;
      }
      const [topic, base] = await Promise.all([this.deps.topic(), this.deps.base()]);
      if (!topic) {
        if (!this.warned) console.error(`switchyard: no ntfy topic to push to in the Keychain (service ${KEYCHAIN.service}, account ${KEYCHAIN.account})`);
        this.warned = true;
        return false;
      }
      this.warned = false;
      // Turned off, or the card closed, while the lookups ran.
      if (!on() || (opts.still && !opts.still())) return false;
      const body = JSON.stringify({
        topic, title: n.title, message: n.body, priority: n.priority,
        ...(n.tags ? { tags: n.tags } : {}),
        ...(base ? { click: n.sessionId ? `${base}/s/${encodeURIComponent(n.sessionId)}` : `${base}/` } : {}),
      });
      const res = await this.deps.post(SERVER, body, { "content-type": "application/json" });
      if (!res.ok) console.error(`switchyard: ntfy answered ${res.status} to "${n.title}"`);
      return res.ok;
    } catch (e: any) {
      // Never the request: its body names the topic.
      console.error(`switchyard: couldn't push "${n.title}" to ntfy: ${e.message}`);
      return false;
    }
  }
}

export async function keychainTopic(): Promise<string | undefined> {
  const out = await promisify(execFile)("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN.service, "-a", KEYCHAIN.account, "-w"], { timeout: 5000 })
    .then((r) => r.stdout.trim(), () => "");
  return out || undefined;
}

export async function httpPost(url: string, body: string, headers: Record<string, string>): Promise<{ ok: boolean; status: number }> {
  const res = await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(10_000), redirect: "error" });
  await res.body?.cancel();
  return { ok: res.ok, status: res.status };
}
