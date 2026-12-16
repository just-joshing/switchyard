// Themes are CSS files: the built-in ones in src/ui/themes, and your own in THEMES_DIR. The broker
// serves /ui/theme.css as src/ui/theme.css followed by every theme, so whatever loads theme.css (the
// app, canvases, add-ons) has them all, and the settings picker lists what it finds there.
//
// A theme file of yours with a built-in one's id (daylight.css) replaces it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceName } from "./notices.ts";
import { ROOT, THEMES_DIR } from "./paths.ts";

export const BUILT_IN_THEMES = join(ROOT, "src/ui/themes");
const BASE = join(ROOT, "src/ui/theme.css");
// The ids theme.js and add-on pages accept in data-theme.
const ID = /^[\w-]{1,30}$/;

// A <layer>-- prefix on a file's name, as a setup-sync tool might add, is dropped from its id.
function found(dir: string): { id: string; path: string }[] {
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".css")); } catch { return []; }
  return names.map((n) => ({ id: sourceName(n.slice(0, -4)), path: join(dir, n) })).filter((f) => ID.test(f.id)).sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The theme files in the order they're served. Night yard comes first, since it also sits on :root
 * and the rest override it. The other built-ins follow, then yours, so a broken file of yours can
 * only spoil the themes served after it.
 */
export function themeFiles(builtIn = BUILT_IN_THEMES, mine = THEMES_DIR): { id: string; path: string }[] {
  const own = found(mine);
  const files = [...found(builtIn).filter((f) => !own.some((o) => o.id === f.id)), ...own];
  const night = files.findIndex((f) => f.id === "night");
  if (night > 0) files.unshift(...files.splice(night, 1));
  return files;
}

export function themeCss(base = BASE, builtIn = BUILT_IN_THEMES, mine = THEMES_DIR): string {
  const themes = themeFiles(builtIn, mine).map((f) => {
    try { return `/* theme: ${f.id} */\n${readFileSync(f.path, "utf8")}`; } catch { return ""; }
  });
  return [readFileSync(base, "utf8"), ...themes].join("\n");
}
