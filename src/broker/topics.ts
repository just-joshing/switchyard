// Topics are tags on top-level conversations (NAS, Money, Switchyard), set by the conversation
// itself with set_topic. The list of topics is whatever conversations carry, so a topic exists while
// some conversation is tagged with it. A helper has no tag of its own and shows its top conversation's.

import { creatorId } from "./leads.ts";

type Tagged = { id: string; topic?: string; lastActiveAt: string; adoptedBy?: string; parentId?: string; startedBy?: string };

/** At most this many topics are listed in a new conversation's note. */
export const NOTE_TOPICS = 40;

/** Two names are the same topic when they differ only in case, spaces, hyphens, underscores, dots or a plural "s". */
const key = (name: string) => name.toLowerCase().replace(/[\s._-]+/g, "").replace(/(?<=..)s$/, "");

/** Every topic in use, most recently active first. */
export function topics(recs: Tagged[]): string[] {
  const seen = new Map<string, string>();
  for (const r of [...recs].sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))) {
    const name = r.topic?.trim();
    if (name && !seen.has(key(name))) seen.set(key(name), name);
  }
  return [...seen.values()];
}

/** The existing topic `name` means, so "nas" lands on "NAS"; otherwise `name` itself, trimmed. Empty clears it. */
export function matchTopic(name: string, existing: string[]): string | undefined {
  const wanted = name.trim().replace(/\s+/g, " ");
  if (!wanted) return undefined;
  return (key(wanted) && existing.find((t) => key(t) === key(wanted))) || wanted;
}

export const sameTopic = (a: string, b: string) => key(a) === key(b);

const LINKS = new Set(["and", "the", "for", "with"]);
const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !LINKS.has(w.toLowerCase())).map(key);

/** The first of `candidates` that is `name`, or shares a word with it: "Phone photos + NAS backups" fits "NAS & network". */
export function fitTopic(name: string, candidates: string[]): string | undefined {
  const mine = new Set([key(name), ...words(name)]);
  return candidates.find((t) => [key(t), ...words(t)].some((w) => mine.has(w)));
}

/** The topic a session shows: its own, or the nearest conversation above it that has one. */
export function topicOf(id: string, recOf: (id: string) => Tagged | undefined): string | undefined {
  const seen = new Set<string>();
  for (let r = recOf(id); r && !seen.has(r.id); r = recOf(creatorId(r) ?? "")) {
    if (r.topic) return r.topic;
    seen.add(r.id);
  }
  return undefined;
}

/** Asks on a new conversation's first message, since a quick question skips what the system note asks. */
export const TOPIC_NUDGE = "(Switchyard note, not shown to the user: before you answer, check the open and recently finished conversations the system note lists. If one is clearly this same task, hand this message to it with file_session's continueIn instead of answering here. Otherwise call set_topic in this turn with this conversation's topic.)";

/** Tells a new conversation to tag itself, with the topics it can reuse. */
export function topicNote(existing: string[]): string {
  const listed = existing.slice(0, NOTE_TOPICS);
  return [
    "Switchyard tags each conversation with a topic, a short name for the part of the user's life or work it belongs to (NAS, Money, Switchyard), so the user never has to. Once you know what this conversation is about, call set_topic once, without asking the user.",
    listed.length
      ? `Reuse one of these when it fits, spelled the same; make a new one only when none does: ${listed.join(", ")}.`
      : "There are no topics yet, so make one: a word or two, broad enough to hold other conversations later.",
  ].join(" ");
}
