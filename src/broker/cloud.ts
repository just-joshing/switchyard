// Copilot cloud tasks a session started, found by their URL in its tools' output. A task counts as
// running while the tool call or shell command that printed its URL is still running here. GitHub
// is asked only whether each task exists: output can show a URL that names no task (a test fixture
// in a diff, say), and a command can delete its task when it ends.

export interface CloudTask {
  url: string;
  startedAt: string;
  /** The tool call whose output first showed the URL. */
  toolCallId: string;
  running: boolean;
  /** The shell the URL came from, once known; it may outlive its tool call. */
  shellId?: string;
  /** GitHub had the task while it was running, or after it stopped. */
  seen?: "running" | "stopped";
}

const stage = (t: CloudTask) => (t.running ? "running" : "stopped");

/** Tasks to look up on GitHub: any not yet found there in the stage it's in now. */
export function cloudToCheck(tasks: CloudTask[]): CloudTask[] {
  return tasks.filter((t) => t.seen !== stage(t));
}

/**
 * What a lookup found: a task GitHub doesn't have is dropped, one it has is marked seen in the stage
 * it was looked up in. `exists` undefined means the lookup failed, which changes nothing.
 */
export function cloudChecked(tasks: CloudTask[], url: string, running: boolean, exists: boolean | undefined): CloudTask[] | undefined {
  const t = tasks.find((x) => x.url === url);
  if (!t || exists === undefined) return undefined;
  if (!exists) return tasks.filter((x) => x !== t);
  const seen = running ? "running" : "stopped";
  return t.seen === seen ? undefined : tasks.map((x) => (x === t ? { ...x, seen } : x));
}

export const cloudTaskId = (url: string) => url.split("/").pop()!;

const KEEP = 20;

/**
 * Cloud task URLs in some output, without query strings. Output still streaming in may end partway
 * through a URL, so `partial` drops a match that runs to the end of the text.
 */
export function cloudTaskUrls(text: string | undefined, partial = false): string[] {
  if (!text) return [];
  const found = [...text.matchAll(/https:\/\/github\.com\/copilot\/tasks\/[A-Za-z0-9][A-Za-z0-9_-]*/g)]
    .filter((m) => !partial || m.index! + m[0].length < text.length)
    .map((m) => m[0]);
  return [...new Set(found)];
}

/** Adds the URLs not seen before as running tasks. Returns undefined when nothing changed. */
export function noteCloudTasks(tasks: CloudTask[], urls: string[], toolCallId: string, now: string, shellId?: string): CloudTask[] | undefined {
  const fresh = urls.filter((url) => !tasks.some((t) => t.url === url));
  if (!fresh.length) return undefined;
  return [...tasks, ...fresh.map((url) => ({ url, startedAt: now, toolCallId, running: true, ...(shellId ? { shellId } : {}) }))].slice(-KEEP);
}

/**
 * A tool call finished. Its tasks stop running, unless it names a shell, which may still be going
 * (async, or past its wait); `cloudShellsEnded` settles those.
 */
export function cloudToolDone(tasks: CloudTask[], toolCallId: string, shellId?: string): CloudTask[] | undefined {
  if (!tasks.some((t) => t.toolCallId === toolCallId && (t.running || (shellId && !t.shellId)))) return undefined;
  return tasks.map((t) => (t.toolCallId !== toolCallId ? t : shellId ? { ...t, shellId: t.shellId ?? shellId } : { ...t, running: false }));
}

/** Stops each running task whose shell has ended. */
export function cloudShellsEnded(tasks: CloudTask[], ended: (shellId: string) => boolean): CloudTask[] | undefined {
  const over = (t: CloudTask) => t.running && !!t.shellId && ended(t.shellId);
  return tasks.some(over) ? tasks.map((t) => (over(t) ? { ...t, running: false } : t)) : undefined;
}

/** Stops every running task, for when the session's runtime and its shells have gone away. */
export function cloudAllStopped(tasks: CloudTask[]): CloudTask[] | undefined {
  return tasks.some((t) => t.running) ? tasks.map((t) => ({ ...t, running: false })) : undefined;
}
