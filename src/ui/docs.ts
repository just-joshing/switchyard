// An effort's docs and threads: the links on its home that aren't GitHub issues or PRs, like the
// Slack threads it was discussed in and the Notebook doc it's planned in.

/** A GitHub issue or PR, which the effort home's board tracks instead. */
export const isWorkItem = (url: string) => /github\.com\/[^/]+\/[^/]+\/(issues|pull)\/\d+/.test(url);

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

/** What was typed in the add box: its URLs, and a name for the link when there's only one. */
export function parseDocInput(text: string): { urls: string[]; title?: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const urls = words.filter((w) => /^https?:\/\/\S+$/.test(w));
  const title = words.filter((w) => !urls.includes(w)).join(" ");
  return { urls, ...(urls.length === 1 && title ? { title } : {}) };
}
