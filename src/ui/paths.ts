// Local file paths written in a message, like `/Users/me/report.md` or `~/Downloads/shot.png`, so
// the thread can turn the ones that exist into links that open a preview.

// A path starts at a slash or `~/` that doesn't continue a word, URL or other path, and has at least
// two parts, so a lone `/exit` or `and/or` isn't one.
const PATH = /(?<![\w/.~:@%+=-])(?:~|\/[\w.@%+=~-]+)(?:\/[\w.@%+=~-]+)+\/?/g;

/** Where each path in the text starts and ends, without the full stop or colon that ends a sentence. */
export function findPaths(text: string): { start: number; end: number; path: string }[] {
  const out: { start: number; end: number; path: string }[] = [];
  for (const m of text.matchAll(PATH)) {
    const path = m[0].replace(/[.:]+$/, "");
    if (path.length > 2) out.push({ start: m.index, end: m.index + path.length, path });
  }
  return out;
}

/** The whole text, if it is one path and nothing else, as inline code often is. */
export function wholePath(text: string): string | undefined {
  const t = text.trim();
  const [only] = findPaths(t);
  return only && only.start === 0 && only.end === t.length ? t : undefined;
}

export const fileName = (path: string) => path.replace(/\/$/, "").split("/").pop() || path;
