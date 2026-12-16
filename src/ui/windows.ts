// This page as a Switchyard window: its name, telling the broker where AeroSpace has it, and the
// conversations typed in it. Names and routing are in ../ui/links.ts.
import { useEffect } from "preact/hooks";
import { LIST, windowName } from "./links.ts";
import { call } from "./api.ts";

// Another device reaches the broker through Tailscale Serve, where a page isn't a Mac window.
const AWAY = location.hostname !== "127.0.0.1" && location.hostname !== "localhost";
const NAME_KEY = "switchyard:next:window";
const TYPED_KEY = "switchyard:next:typed";

const asked = new URLSearchParams(location.search).get("window") || sessionStorage.getItem(NAME_KEY);

/** A conversation's link opened in a browser tab rather than in a Switchyard window, to be handed to the window that shows it. */
export const HANDOFF = !AWAY && !asked && /^\/s\/[^/]+$/.test(location.pathname);

/** This window's name, from ?window= when it opened; links inside it drop the query, so the tab keeps it. */
export const WINDOW: string | undefined = AWAY || HANDOFF ? undefined : (() => {
  const name = windowName(asked || LIST);
  // A window from before topics, opened on an add-on or a conversation, shows it again.
  const old = /^(addon|session)-(.+)$/.exec(asked ?? "");
  if (old && location.pathname === "/") history.replaceState(null, "", `/${old[1] === "addon" ? "a" : "s"}/${encodeURIComponent(old[2])}`);
  sessionStorage.setItem(NAME_KEY, name);
  return name;
})();

export const eventsPath = WINDOW ? `/api/events?window=${encodeURIComponent(WINDOW)}` : "/api/events";

/** The conversations typed in this window, which it keeps showing until they're done. */
export const typed = (): Set<string> => new Set(JSON.parse(sessionStorage.getItem(TYPED_KEY) ?? "[]"));
export function typedHere(id: string) {
  const ids = typed();
  if (ids.has(id)) return;
  sessionStorage.setItem(TYPED_KEY, JSON.stringify([...ids, id].slice(-50)));
}

export const focusWindow = (name: string) => call("POST", `windows/${encodeURIComponent(name)}/focus`);

/** Tells the broker this window was used, and where AeroSpace has it, each time it gains focus. */
export function useWindowPresence() {
  useEffect(() => {
    if (!WINDOW) return;
    const path = `windows/${encodeURIComponent(WINDOW)}`;
    // The wait lets AeroSpace catch up when something else focused the window.
    const here = () => setTimeout(() => { if (document.hasFocus()) call("POST", `${path}/here`).catch(() => {}); }, 500);
    const seen = () => { call("POST", `${path}/seen`).catch(() => {}); here(); };
    seen();
    addEventListener("focus", seen);
    return () => removeEventListener("focus", seen);
  }, []);
}
