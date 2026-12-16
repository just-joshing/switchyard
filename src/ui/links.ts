// Shareable addresses: /s/<session id> opens a session and /e/<effort id> an effort's home.

/** The session or effort a path names, if it's a link. */
export function deepLink(path: string): { sessionId: string } | { effortId: string } | undefined {
  const m = path.match(/^\/([se])\/([^/]+)\/?$/);
  if (!m) return undefined;
  const id = decodeURIComponent(m[2]);
  return m[1] === "s" ? { sessionId: id } : { effortId: id };
}

/**
 * The session or effort a link in a message points to, when it's a Switchyard address: on the origin
 * this page came from, or on loopback, which is how agents write them even when the page is open on
 * the phone through Tailscale.
 */
export function appLink(href: string, here: { origin: string }): ReturnType<typeof deepLink> {
  let url: URL;
  try { url = new URL(href, here.origin); } catch { return undefined; }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.origin !== here.origin && !loopback) return undefined;
  return deepLink(url.pathname);
}

export const sessionLink = (origin: string, id: string) => `${origin}/s/${encodeURIComponent(id)}`;
export const effortLink = (origin: string, id: string) => `${origin}/e/${encodeURIComponent(id)}`;

// Windows. "main" shows everything. A pop-out is a window opened on one effort, session or add-on, and is
// named after it, so it can be found again and remembers the workspace it was last on. The broker
// imports this file too, but only restarts on changes under src/broker.
export type PopOut = { effortId: string } | { sessionId: string } | { addonId: string };

export const MAIN = "main";

export function popOutName(p: PopOut): string {
  return "effortId" in p ? `effort-${p.effortId}` : "sessionId" in p ? `session-${p.sessionId}` : `addon-${p.addonId}`;
}

/** What a pop-out window opened on, from its name; undefined for the main window or any other name. */
export function popOutOf(window: string): PopOut | undefined {
  const m = window.match(/^(effort|session|addon)-(.+)$/);
  if (!m) return undefined;
  return m[1] === "effort" ? { effortId: m[2] } : m[1] === "session" ? { sessionId: m[2] } : { addonId: m[2] };
}

// The new UI's windows are views of topics. A topic window, named topic-<slug>, shows one topic's
// conversations. The list window shows the rest.
export const LIST = "all";

export const topicSlug = (topic: string) => topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "topic";
export const topicWindow = (topic: string) => `topic-${topicSlug(topic)}`;
/** The slug of the topic a window shows, if it's a topic window. */
export const windowTopic = (window: string): string | undefined => window.match(/^topic-(.+)$/)?.[1];
/** Whether the window opens the new UI (/next) rather than today's. */
export const isNextWindow = (window: string) => window === LIST || !!windowTopic(window);

/** The new UI window that shows conversations no topic window does: the list window, else the first one opened. */
export const listWindow = (open: string[]) => open.includes(LIST) ? LIST : open.find(isNextWindow);

/** The window `switchyard open <name>` means: a window's own name, else a topic's window. */
export const namedWindow = (name: string) => name === MAIN || isNextWindow(name) || popOutOf(name) ? name : topicWindow(name);

/**
 * The window that shows a session or effort, takes links to it and notifies about it: the session's
 * own pop-out, else its effort's, else its topic's window, else the window it was started in, else
 * the main window, else the new UI's listWindow, else the open window used last. With none open, a
 * new main window.
 */
export function owningWindow(of: { sessionId?: string; effortId?: string; topic?: string; startedIn?: string }, open: string[], seen: { id: string; lastSeenAt: string }[]): { window: string; open: boolean } {
  const own = [
    of.sessionId && popOutName({ sessionId: of.sessionId }), of.effortId && popOutName({ effortId: of.effortId }),
    of.topic && topicWindow(of.topic), of.startedIn, MAIN, listWindow(open),
  ].find((w) => w && open.includes(w));
  if (own) return { window: own, open: true };
  const latest = seen.filter((w) => open.includes(w.id)).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))[0]?.id ?? open[0];
  return latest ? { window: latest, open: true } : { window: MAIN, open: false };
}
