// A canvas Switchyard provides itself: a few options side by side, for the user to compare and pick
// one, or several when the board allows it, or to answer the same question about each one. The agent opens it with open_canvas; the user's pick
// arrives in the session as their message, or as the answer to the question card the session is
// waiting on.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { PORT, STATE_DIR } from "./paths.ts";
import { sdk } from "./sdk.ts";

export interface Option { id: string; label: string; note?: string; svg?: string; html?: string; images?: string[] }
export interface Board { sessionId: string; title: string; question?: string; previewSizes?: number[]; multiple?: boolean; answers?: string[]; options: Option[]; picked?: string; picks?: string[]; answered?: Record<string, string>; rev?: number; opened?: string; seen?: string[] }

// Boards are kept on disk, so an open canvas still shows after the broker restarts. The agent picks
// the instance id, so two sessions can use the same one; each session's boards get their own folder.
const DIR = join(STATE_DIR, "canvases");
const MAX_OPTIONS = 12;
const MAX_CONTENT = 200_000;
const MAX_IMAGES = 4;
const MAX_ANSWERS = 5;
// A board can carry megabytes of inline previews, so only the few used last stay in memory.
const KEEP_BOARDS = 8;
export const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

const optionSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "Short id; defaults to A, B, C…" },
    label: { type: "string", description: "Name shown on the card" },
    note: { type: "string", description: "One or two sentences on what this option is going for; line breaks show, so details can go one per line" },
    svg: { type: "string", description: "A complete <svg> document to preview" },
    html: { type: "string", description: "A small self-contained HTML document to preview instead (no scripts run)" },
    images: { type: "array", items: { type: "string" }, maxItems: MAX_IMAGES, description: "Absolute paths to local PNG, JPEG, WebP or GIF files to show instead, side by side (for example a whole render and a close-up). Use this for renders rather than inlining them in html." },
  },
  required: ["label"],
} as const;

const boardSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "What is being chosen, e.g. 'Logo options'" },
    question: { type: "string", description: "Optional prompt shown above the options" },
    previewSizes: { type: "array", items: { type: "number" }, description: "Also show each SVG at these pixel sizes, e.g. [16, 32] for icons" },
    multiple: { type: "boolean", description: "Let the user select several options and send them together as one message" },
    answers: { type: "array", items: { type: "string" }, minItems: 2, maxItems: MAX_ANSWERS, description: "Ask the same question about every option instead of picking, e.g. [\"Yes\", \"No\", \"Not sure\"]: each card gets these as buttons, and the user sends one answer per option together as one message. Replaces multiple." },
    options: { type: "array", items: optionSchema, minItems: 1, maxItems: MAX_OPTIONS },
  },
  required: ["title", "options"],
} as const;

const safeId = (s: string) => s.replace(/[^\w.-]/g, "_");
const folder = (sessionId: string) => join(DIR, sessionId.replace(/[^\w-]/g, "_"));

function read(sessionId: string, instanceId: string): Board | null {
  // Boards saved before they had a folder per session still count for the session that opened them.
  for (const path of [join(folder(sessionId), `${safeId(instanceId)}.json`), join(DIR, `${safeId(instanceId)}.json`)]) {
    if (!existsSync(path)) continue;
    let b: Board;
    try {
      b = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      console.error(`switchyard: can't read Choices board ${path}: ${(e as Error).message}`);
      continue;
    }
    if (b?.sessionId === sessionId && Array.isArray(b.options)) return b;
  }
  return null;
}

export class Choices {
  private readonly onPick: (sessionId: string, text: string, label: string) => Promise<void>;
  private readonly onChange: (sessionId: string, instanceId: string) => void;
  /** Whether each board asked about exists, so session summaries don't read the disk on every update. */
  private readonly known = new Map<string, boolean>();
  /** The boards used most recently, oldest first. */
  private readonly recent = new Map<string, Board>();
  private readonly sending = new Set<string>();

  constructor(onPick: (sessionId: string, text: string, label: string) => Promise<void>, onChange: (sessionId: string, instanceId: string) => void) {
    this.onPick = onPick;
    this.onChange = onChange;
  }

  readonly canvas = sdk.createCanvas({
    id: "choices",
    displayName: "Choices",
    description: "Show the user a few visual options side by side (SVG, small HTML, or local image files) to compare and pick one, several with multiple: true, or answer each (yes/no and the like) with answers; their pick arrives as their next message. Give each new decision its own board with a new instanceId: the user may have hidden an older board, and updating it doesn't bring it back into view. After opening or updating a board, wait for the pick: ask the same question with ask_user, using the options' labels as its choices (a pick on the board answers it), or end your turn (task_complete in autopilot). Don't apply an option the user hasn't picked.",
    inputSchema: boardSchema as any,
    actions: [
      {
        name: "set_options",
        description: "Replace what the canvas shows with a revised round of the same decision. Clears any earlier pick. A different decision gets its own board through open_canvas.",
        inputSchema: boardSchema as any,
        handler: (ctx) => {
          if (!this.replace(ctx.sessionId, ctx.instanceId, ctx.input)) throw new sdk.CanvasError("not_found", "This canvas is no longer open.");
          return "Updated.";
        },
      },
      {
        name: "get_choice",
        description: "Which option the user picked, if any; on a multiple board, every option they sent; on an answers board, each option's answer sent so far. Their pick reaches you on its own, as their next message or as the answer to the question you're waiting on, so don't call this to wait for one.",
        handler: (ctx) => {
          const b = this.board(ctx.sessionId, ctx.instanceId);
          if (b?.answers) return { answered: b.options.filter((x) => b.answered?.[x.id]).map((x) => ({ id: x.id, label: x.label, answer: b.answered![x.id] })) };
          if (b?.multiple) return { picked: b.options.filter((x) => b.picks?.includes(x.id)).map((x) => ({ id: x.id, label: x.label })) };
          const o = b?.options.find((x) => x.id === b.picked);
          return o ? { picked: o.id, label: o.label } : { picked: null };
        },
      },
    ],
    open: (ctx) => {
      const board = this.open(ctx.sessionId, ctx.instanceId, ctx.input);
      // The runtime only accepts absolute URLs; the page's own requests stay relative, so it works
      // whichever host name the window uses.
      return { url: Choices.url(ctx.sessionId, ctx.instanceId), title: board.title };
    },
  });

  /**
   * The board an open shows. Reopening a closed canvas resends its board with `reopen`, and a
   * resumed session's runtime opens each canvas again with the input it was first opened with; both
   * keep the board as it is now, later rounds and picks included. So does any input the board was
   * opened with before: an agent that opened a new round with open_canvas leaves the runtime holding
   * the first round's input, and a resume must not bring that round back. Any other input starts a
   * new board.
   */
  open(sessionId: string, instanceId: string, input: unknown): Board {
    const parsed = this.parse(input, sessionId);
    const opened = createHash("sha256").update(JSON.stringify(parsed)).digest("hex").slice(0, 16);
    const was = this.board(sessionId, instanceId);
    const seen = was ? [was.opened, ...(was.seen ?? [])].filter((h): h is string => !!h) : [];
    const keep = was && ((input as any)?.reopen || seen.includes(opened));
    if (!keep) rejectDuplicatePreviews(parsed.options);
    const board = keep ? was : { ...parsed, opened, seen: seen.slice(0, 20), rev: this.nextRev(sessionId, instanceId) };
    this.save(instanceId, board);
    return board;
  }

  /** New options for an open board. It stays a multiple or answers board unless the input says otherwise. */
  replace(sessionId: string, instanceId: string, input: unknown): boolean {
    const was = this.board(sessionId, instanceId);
    if (!was) return false;
    const next = this.parse(input, sessionId);
    rejectDuplicatePreviews(next.options);
    if ((input as any)?.multiple === undefined) next.multiple = was.multiple;
    if ((input as any)?.answers === undefined) next.answers = was.answers;
    this.save(instanceId, { ...next, opened: was.opened, seen: was.seen, rev: this.nextRev(sessionId, instanceId) });
    return true;
  }

  static url(sessionId: string, instanceId: string): string {
    return `http://127.0.0.1:${PORT}/ui/choices.html?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(instanceId)}`;
  }

  has(sessionId: string, instanceId: string): boolean {
    return this.known.get(`${sessionId}/${instanceId}`) ?? !!this.board(sessionId, instanceId);
  }

  board(sessionId: string, instanceId: string): Board | undefined {
    const key = `${sessionId}/${instanceId}`;
    const b = this.recent.get(key) ?? (this.known.get(key) === false ? null : read(sessionId, instanceId));
    if (!b) { this.known.set(key, false); return undefined; }
    this.remember(key, b);
    return b;
  }

  private remember(key: string, board: Board): void {
    this.known.set(key, true);
    this.recent.delete(key);
    this.recent.set(key, board);
    if (this.recent.size > KEEP_BOARDS) this.recent.delete(this.recent.keys().next().value!);
  }

  /**
   * Sends a pick to the session, and marks it on the board only once it's there. `rev` is the board
   * the page showed, so a pick made just as the agent replaced the options isn't sent. A multiple
   * board sends all the options given in one message, and remembers every option sent so far.
   */
  async pick(sessionId: string, instanceId: string, optionIds: string | string[], rev: number): Promise<void> {
    const key = `${sessionId}/${instanceId}`;
    const b = this.board(sessionId, instanceId);
    const ids = new Set([optionIds].flat());
    const chosen = b?.options.filter((x) => ids.has(x.id)) ?? [];
    if (!b || !chosen.length || chosen.length !== ids.size) throw new Error("no such option");
    if (b.answers) throw new Error("this board takes an answer for each option");
    if (chosen.length > 1 && !b.multiple) throw new Error("this board takes one pick");
    if (!b.multiple && b.picked) throw new Error("this board is already answered");
    if (rev !== (b.rev ?? 0)) throw new Error("the options changed, so pick again from the new ones");
    if (this.sending.has(key)) throw new Error("a pick is already on its way");
    this.sending.add(key);
    const where = b.title ? ` (${b.title})` : "";
    const [o] = chosen;
    try {
      if (chosen.length === 1) await this.onPick(sessionId, `I pick ${o.id}: ${o.label}${where}.`, o.label);
      else await this.onPick(sessionId, `I pick ${chosen.map((x) => x.id).join(", ")}${where}:\n${chosen.map((x) => `- ${x.id}: ${x.label}`).join("\n")}`, chosen.map((x) => x.label).join(", "));
    } finally {
      this.sending.delete(key);
    }
    const now = this.board(sessionId, instanceId);
    if (now && now.rev === b.rev) {
      this.save(instanceId, now.multiple ? { ...now, picks: [...new Set([...(now.picks ?? []), ...ids])] } : { ...now, picked: o.id });
    }
  }

  /**
   * Sends one answer per option in a single message, and remembers each once it's there. Like a
   * pick, it's refused when the page showed an older board.
   */
  async answer(sessionId: string, instanceId: string, given: Record<string, string>, rev: number): Promise<void> {
    const key = `${sessionId}/${instanceId}`;
    const b = this.board(sessionId, instanceId);
    if (!b?.answers) throw new Error("this board doesn't take answers");
    const chosen = b.options.filter((x) => Object.hasOwn(given, x.id));
    if (!chosen.length || chosen.length !== Object.keys(given).length) throw new Error("no such option");
    if (chosen.some((x) => !b.answers!.includes(given[x.id]))) throw new Error("no such answer");
    if (rev !== (b.rev ?? 0)) throw new Error("the options changed, so answer again for the new ones");
    if (this.sending.has(key)) throw new Error("answers are already on their way");
    this.sending.add(key);
    const where = b.title ? ` (${b.title})` : "";
    try {
      await this.onPick(sessionId, `My answers${where}:\n${chosen.map((x) => `- ${x.id}: ${given[x.id]} (${x.label})`).join("\n")}`, chosen.map((x) => `${x.id}: ${given[x.id]}`).join(", "));
    } finally {
      this.sending.delete(key);
    }
    const now = this.board(sessionId, instanceId);
    if (now && now.rev === b.rev) this.save(instanceId, { ...now, answered: { ...now.answered, ...Object.fromEntries(chosen.map((x) => [x.id, given[x.id]])) } });
  }

  /**
   * Marks the board a question card was about as answered, when the user answered the card rather
   * than the board, so the board doesn't sit there inviting a second answer. The board is the newest
   * one-pick board in the session whose options the card's choices name, and only an answer that
   * names one of them picks it: "Explain more" or an answer in the user's own words leaves it open.
   */
  settle(sessionId: string, choices: string[] | undefined, answer: string): void {
    if (!choices?.length) return;
    const dir = folder(sessionId);
    let files: { instanceId: string; at: number }[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => ({ instanceId: f.slice(0, -5), at: statSync(join(dir, f)).mtimeMs }));
    } catch {
      return;
    }
    for (const { instanceId } of files.sort((a, b) => b.at - a.at)) {
      const b = this.board(sessionId, instanceId);
      if (!b || b.multiple || b.answers) continue;
      const named = b.options.filter((o) => choices.some((c) => namesOption(c, o)));
      if (named.length < Math.min(2, b.options.length)) continue;
      const o = b.options.find((x) => namesOption(answer, x));
      if (o && b.picked !== o.id) this.save(instanceId, { ...b, picked: o.id });
      return;
    }
  }

  private nextRev(sessionId: string, instanceId: string): number {
    return (this.board(sessionId, instanceId)?.rev ?? 0) + 1;
  }

  /** A file the board itself lists, so the page can only ever load what the agent put on it. */
  imagePath(sessionId: string, instanceId: string, optionId: string, n: number): string | undefined {
    return this.board(sessionId, instanceId)?.options.find((o) => o.id === optionId)?.images?.[n];
  }

  private parse(input: unknown, sessionId: string): Board {
    const i = (input ?? {}) as any;
    const raw = Array.isArray(i.options) ? i.options.slice(0, MAX_OPTIONS) : [];
    if (!raw.length) throw new sdk.CanvasError("invalid_input", "Give at least one option.");
    const options = raw.map((o: any, n: number): Option => ({
      id: String(o?.id ?? String.fromCharCode(65 + n)).slice(0, 20),
      label: String(o?.label ?? `Option ${String.fromCharCode(65 + n)}`).slice(0, 120),
      note: o?.note ? String(o.note).slice(0, 600) : undefined,
      svg: typeof o?.svg === "string" ? o.svg.slice(0, MAX_CONTENT) : undefined,
      html: typeof o?.html === "string" ? o.html.slice(0, MAX_CONTENT) : undefined,
      images: imagePaths(o?.images),
    }));
    const sizes = Array.isArray(i.previewSizes) ? i.previewSizes.map(Number).filter((n: number) => n >= 8 && n <= 512).slice(0, 4) : undefined;
    const answers = Array.isArray(i.answers) ? [...new Set(i.answers.map((a: unknown) => String(a).trim().slice(0, 40)).filter(Boolean))].slice(0, MAX_ANSWERS) as string[] : [];
    return { sessionId, title: String(i.title ?? "Choices").slice(0, 120), question: i.question ? String(i.question).slice(0, 600) : undefined, previewSizes: sizes, multiple: (i.multiple === true && answers.length < 2) || undefined, answers: answers.length >= 2 ? answers : undefined, options };
  }

  private save(instanceId: string, board: Board): void {
    const dir = folder(board.sessionId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${safeId(instanceId)}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(board));
    renameSync(`${file}.tmp`, file);
    this.remember(`${board.sessionId}/${instanceId}`, board);
    this.onChange(board.sessionId, instanceId);
  }
}

function imagePaths(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const paths = v.filter((p): p is string => typeof p === "string" && isAbsolute(p) && !!IMAGE_TYPES[extname(p).toLowerCase()]).slice(0, MAX_IMAGES);
  return paths.length ? paths : undefined;
}

/** Refuses a board where two options show the same preview, since the user can't pick between pictures that look alike. */
function rejectDuplicatePreviews(options: Option[]): void {
  const imageKey = imageKeys(options);
  const first = new Map<string, Option>();
  for (const o of options) {
    const key = previewKey(o, imageKey);
    if (!key) continue;
    const same = first.get(key);
    if (same) throw new sdk.CanvasError("invalid_input", `Options "${same.label}" and "${o.label}" have the same visual preview. Give each option its own image, HTML or SVG.`);
    first.set(key, o);
  }
}

/** The preview an option shows, taken in the order choices.html picks it. */
function previewKey(o: Option, imageKey: Map<string, string>): string | undefined {
  if (o.images?.length) return "img:" + JSON.stringify(o.images.map((p) => imageKey.get(p)));
  if (o.svg?.trim()) return "svg:" + o.svg.trim();
  if (o.html?.trim()) return "html:" + o.html.trim();
  return undefined;
}

/**
 * What each image on a board compares by: its bytes when another image there is a plain file of the
 * same size, so two copies of one render match, and its path otherwise. Reading blocks the broker,
 * so it reads only files that could match; reading a FIFO would wait until something wrote to it.
 */
function imageKeys(options: Option[]): Map<string, string> {
  const paths = [...new Set(options.flatMap((o) => o.images ?? []))];
  const size = new Map(paths.map((p) => [p, plainFileSize(p)]));
  const sharesSize = (p: string) => size.get(p) !== undefined && paths.some((q) => q !== p && size.get(q) === size.get(p));
  return new Map(paths.map((p) => [p, sharesSize(p) ? sha256(p) ?? p : p]));
}

function plainFileSize(path: string): number | undefined {
  try {
    const s = statSync(path);
    return s.isFile() ? s.size : undefined;
  } catch {
    return undefined;
  }
}

function sha256(path: string): string | undefined {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return undefined;
  }
}

/** Whether a question card's choice is this option: its label or its id, with or without the other in front, give or take a "(Recommended)" mark. */
function namesOption(choice: string, o: Option): boolean {
  const plain = (s: string) => s.replace(/\s*\(recommended\)\s*$/i, "").trim().toLowerCase();
  const c = plain(choice);
  const id = o.id.toLowerCase();
  const label = plain(o.label);
  if (c === label || c === id) return true;
  const rest = c.startsWith(id) ? c.slice(id.length).replace(/^\s*[:.)\-–—·]\s*/, "") : undefined;
  return rest !== undefined && rest !== c.slice(id.length) && rest === label;
}

/**
 * How a pick answers a question card the session is waiting on: as the card's own choice when one
 * has the same label, give or take a "(Recommended)" mark, or else in the pick's words. Undefined
 * when the card only takes its listed choices and none matches.
 */
export function pickAnswer(ask: { choices?: string[]; allowFreeform?: boolean }, label: string, text: string): { answer: string; wasFreeform: boolean } | undefined {
  const plain = (s: string) => s.replace(/\s*\(recommended\)\s*$/i, "").trim().toLowerCase();
  const choice = ask.choices?.find((c) => plain(c) === plain(label));
  if (choice) return { answer: choice, wasFreeform: false };
  return ask.allowFreeform === false ? undefined : { answer: text, wasFreeform: true };
}
