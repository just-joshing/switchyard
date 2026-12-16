// Windows. A window is a view of topics: a topic window, named topic-<slug>, shows one topic's
// conversations, and the list window shows the rest. The broker imports this file too, but only
// restarts on changes under src/broker.

export const LIST = "all";

export const topicSlug = (topic: string) => topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "topic";
export const topicWindow = (topic: string) => `topic-${topicSlug(topic)}`;
/** The slug of the topic a window shows, if it's a topic window. */
export const windowTopic = (window: string): string | undefined => window.match(/^topic-(.+)$/)?.[1];

/** The window a name opens: a topic window keeps its name, and any other name is the list window. */
export const windowName = (name: string) => windowTopic(name) ? name : LIST;

/** The window that shows conversations no topic window does: the list window, else the first one opened. */
export const listWindow = (open: string[]) => open.includes(LIST) ? LIST : open[0];

/** The window `switchyard open <name>` means: a window's own name, else a topic's window. "main" is the list window's old name. */
export const namedWindow = (name: string) => name === LIST || name === "main" ? LIST : windowTopic(name) ? name : topicWindow(name);

/**
 * The window that shows a conversation, takes links to it and gets its dot in Sketchybar: its
 * topic's window, else the window it was started in, else the list window. With none open, a new
 * list window.
 */
export function owningWindow(of: { topic?: string; startedIn?: string }, open: string[]): { window: string; open: boolean } {
  const own = [of.topic && topicWindow(of.topic), of.startedIn, listWindow(open)].find((w) => w && open.includes(w));
  return own ? { window: own, open: true } : { window: LIST, open: false };
}
