// Live pages for another device. A Page's url block can frame a server on this Mac, like
// http://127.0.0.1:7351/, which a phone can't reach. The broker relays those pages on a listener of
// their own, which `tailscale serve` puts on a second HTTPS port. That port makes it a different
// origin from Switchyard's, so a relayed page has no more power over Switchyard than it has on the
// Mac. Each local site gets a random link prefix (/f/<token>/), minted only for addresses a Page
// shows, and a request only ever goes to the site its prefix names, never to Switchyard's own ports.
// Unlike on the Mac, every relayed site shares the relay's one origin, so two of them open at once
// can read each other.
import { randomBytes } from "node:crypto";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { Duplex } from "node:stream";

const PREFIX = /^\/f\/([A-Za-z0-9_-]{22})(\/.*)?$/;
const HOP = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"];

export function isLocal(url: URL): boolean {
  return ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"].includes(url.hostname) || url.hostname.endsWith(".localhost");
}

export class Frames {
  /** Local ports the relay never reaches: Switchyard's own. */
  private readonly closed: number[];
  constructor(closed: number[]) { this.closed = closed; }

  private byOrigin = new Map<string, string>();
  private byToken = new Map<string, string>();

  /** The relay path for a local address, like /f/<token>/index.html?x=1. */
  path(url: URL): string {
    let token = this.byOrigin.get(url.origin);
    if (!token) {
      token = randomBytes(16).toString("base64url");
      this.byOrigin.set(url.origin, token);
      this.byToken.set(token, url.origin);
    }
    return `/f/${token}${url.pathname}${url.search}${url.hash}`;
  }

  /**
   * Where a request goes. A page's own links and fetches that start with "/" lose the prefix, so
   * those are matched by the prefix in their Referer, which the browser sends in full to its own origin.
   */
  target(req: Pick<IncomingMessage, "url" | "headers">): { url: URL; token: string; path: string; byReferer?: boolean } | undefined {
    const raw = req.url ?? "/";
    const own = PREFIX.exec(raw.split("?")[0]);
    const from = own ? undefined : PREFIX.exec(URL.parse(String(req.headers.referer ?? ""))?.pathname ?? "");
    const token = own?.[1] ?? from?.[1];
    const origin = token && this.byToken.get(token);
    if (!origin) return undefined;
    const path = own ? `${own[2] ?? "/"}${raw.slice(raw.split("?")[0].length)}` : raw;
    // "//host/" or "/\host/" would name another site, so only a plain path is followed.
    if (!/^\/(?![/\\])/.test(path)) return undefined;
    const url = URL.parse(origin + path);
    if (!url || url.origin !== origin || this.closed.includes(Number(url.port || (url.protocol === "https:" ? 443 : 80)))) return undefined;
    return { url, token, path, byReferer: !own };
  }

  relay(req: IncomingMessage, res: ServerResponse): void {
    const to = this.target(req);
    if (!to) return void res.writeHead(404, { "content-type": "text/plain" }).end("Switchyard has no live page here. Open it from its canvas again.");
    // A link to "/page" opens a document without the prefix, whose own requests then couldn't be
    // matched, so the frame is sent to the prefixed address instead.
    if (to.byReferer && req.headers["sec-fetch-mode"] === "navigate") return void res.writeHead(302, { location: `/f/${to.token}${to.path}` }).end();
    const target = to.url;
    const out = (target.protocol === "https:" ? httpsRequest : httpRequest)(target, {
      method: req.method,
      headers: forwardHeaders(req, target),
      // A local dev server's certificate is usually self-signed.
      rejectUnauthorized: false,
    }, (r) => {
      const headers = { ...r.headers };
      for (const h of HOP) delete headers[h];
      if (typeof headers.location === "string") headers.location = relocate(headers.location, target.origin, to.token);
      res.writeHead(r.statusCode ?? 502, headers);
      r.pipe(res);
    });
    out.on("error", (e) => { if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" }); res.end(`The page on this Mac didn't answer: ${e.message}`); });
    req.pipe(out);
  }

  /** WebSockets, such as a dev server's live reload, pass straight through. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const to = this.target(req);
    if (!to) return void socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    const target = to.url;
    const port = Number(target.port || (target.protocol === "https:" ? 443 : 80));
    const host = target.hostname.replace(/^\[|\]$/g, "");
    const up = target.protocol === "https:" ? tlsConnect({ host, port, rejectUnauthorized: false }) : connect(port, host);
    up.once(target.protocol === "https:" ? "secureConnect" : "connect", () => {
      const lines = [`${req.method} ${target.pathname}${target.search} HTTP/1.1`];
      for (const [k, v] of Object.entries({ ...forwardHeaders(req, target), connection: "Upgrade", upgrade: req.headers.upgrade })) {
        for (const one of [v].flat()) if (one !== undefined) lines.push(`${k}: ${one}`);
      }
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  }
}

/** The request's headers as the local site should see them: its own host and origin, no Tailscale identity. */
function forwardHeaders(req: IncomingMessage, target: URL): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || HOP.includes(k) || k.startsWith("tailscale-") || k.startsWith("x-forwarded-")) continue;
    headers[k] = v;
  }
  headers.host = target.host;
  if (headers.origin) headers.origin = target.origin;
  delete headers.referer;
  return headers;
}

/** A redirect to the local site, moved under its relay prefix. */
export function relocate(location: string, origin: string, token: string): string {
  if (location.startsWith("/") && !location.startsWith("//")) return `/f/${token}${location}`;
  const u = URL.parse(location);
  return u && u.origin === origin ? `/f/${token}${u.pathname}${u.search}${u.hash}` : location;
}
