// Slash-command suggestions as you type, as in the CLI: commands while you type the name, then the
// command's own choices (or, for /model, the models) once you're past it.

export interface Command { name: string; aliases: string[]; description: string; kind?: string; hint?: string; choices?: { name: string; description: string }[]; duringRun?: boolean }
export interface Suggestion { label: string; hint?: string; description: string; tag?: string; fill: string; command?: Command }

const SLASH = /^\/(\S*)(?:\s([\s\S]*))?$/;

export const findCommand = (commands: Command[], word: string) => {
  const w = word.toLowerCase();
  return commands.find((c) => [c.name, ...c.aliases].some((n) => n.toLowerCase() === w));
};

/**
 * What to offer for the box's text: the commands that match the word typed so far (those starting
 * with it, then those containing it), or for a whole command name followed by a space, its usage
 * and the choices that match its argument.
 */
export function suggest(text: string, commands: Command[], models: { id: string; name: string }[] = []): { suggestions: Suggestion[]; usage?: Command } {
  const m = SLASH.exec(text);
  if (!m) return { suggestions: [] };
  const word = m[1].toLowerCase();
  if (m[2] === undefined) {
    const starts = commands.filter((c) => [c.name, ...c.aliases].some((n) => n.toLowerCase().startsWith(word)));
    const contains = word ? commands.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(word)) : [];
    return { suggestions: [...starts, ...contains].map((c) => ({ label: `/${c.name}`, hint: c.hint, description: c.description, tag: c.kind === "skill" ? "skill" : undefined, fill: `/${c.name} `, command: c })) };
  }
  const usage = findCommand(commands, m[1]);
  if (!usage || /\s/.test(m[2])) return { suggestions: [], usage };
  const arg = m[2].toLowerCase();
  // /model takes a model id, which nobody remembers, so its models are found by id or name.
  const options = usage.choices?.length || !/^models?$/i.test(usage.name)
    ? (usage.choices ?? []).filter((c) => c.name.toLowerCase().startsWith(arg))
    : models.map((x) => ({ name: x.id, description: x.name })).filter((c) => `${c.name} ${c.description}`.toLowerCase().includes(arg));
  // An argument that's already one of them is done, even when a longer one starts with it.
  if (options.some((c) => c.name === m[2])) return { usage, suggestions: [] };
  return { usage, suggestions: options.map((c) => ({ label: c.name, description: c.description, fill: `/${usage.name} ${c.name} ` })) };
}
