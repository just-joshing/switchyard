// What to call a doc or thread a conversation made or was handed, like a Slack thread or a Notebook doc.

/** Where a link lives, and what to call it until someone names it. */
export function docLabel(url: string): { site: string; title: string } {
  const u = URL.parse(url);
  if (!u) return { site: "link", title: url };
  if (u.hostname.endsWith(".slack.com")) {
    const thread = /\/p\d+/.test(u.pathname) || u.searchParams.has("thread_ts");
    return { site: "Slack", title: thread ? "Slack thread" : "Slack channel" };
  }
  if (u.hostname === "github.com" && /^\/[^/]+\/notebooks\//.test(u.pathname)) return { site: "Notebook", title: `Notebook ${u.pathname.split("/").pop()}` };
  const host = u.hostname.replace(/^www\./, "");
  const path = u.pathname.replace(/\/$/, "");
  return { site: host, title: `${host}${path.length > 30 ? `${path.slice(0, 29)}…` : path}` };
}
