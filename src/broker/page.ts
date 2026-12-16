// A canvas Switchyard provides itself: a page beside the chat for anything the user would scan
// rather than read. The agent builds it from blocks (markdown, a sortable table, a board of cards, a
// form, images, a live local page, or free HTML) and can replace one block at a time as work moves. Form answers, and
// anything a free HTML block offers to send once the user confirms it, arrive in the session as the
// user's message.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { IMAGE_TYPES } from "./choices.ts";

/** Videos an images block can show alongside its pictures, such as a recorded demo. */
export const VIDEO_TYPES: Record<string, string> = { ".webm": "video/webm", ".mp4": "video/mp4" };
export const mediaType = (path: string): string | undefined => IMAGE_TYPES[extname(path).toLowerCase()] ?? VIDEO_TYPES[extname(path).toLowerCase()];
import { PORT, STATE_DIR } from "./paths.ts";
import { sdk } from "./sdk.ts";

export type Tone = "good" | "warn" | "bad" | "info";
export interface Field { name: string; label: string; type: string; options?: string[]; value?: string | number | boolean; min?: number; max?: number; step?: number; help?: string }
export interface Block {
  id: string;
  kind: "markdown" | "table" | "board" | "form" | "images" | "html" | "url";
  title?: string;
  text?: string;
  columns?: string[];
  rows?: string[][];
  lanes?: { label: string; cards: { title: string; note?: string; tag?: string; tone?: Tone }[] }[];
  fields?: Field[];
  submit?: string;
  paths?: string[];
  html?: string;
  url?: string;
  height?: number;
}
export interface Page { sessionId: string; title: string; blocks: Block[]; rev?: number; opened?: string; seen?: string[]; submitted?: Record<string, Record<string, string>> }

const DIR = join(STATE_DIR, "pages");
const KINDS = ["markdown", "table", "board", "form", "images", "html", "url"] as const;
// Agents often name a markdown block's kind after its field, as {kind: "text", text: "…"}. The runtime
// refuses a kind the schema doesn't list before the page sees it, so the schema lists these too.
const ALIASES: Record<string, (typeof KINDS)[number]> = { text: "markdown" };
const FIELD_TYPES = ["text", "textarea", "number", "select", "radio", "checkbox", "range"];
const TONES = ["good", "warn", "bad", "info"];
const MAX_BLOCKS = 30;
const MAX_ID = 40;
// The field each kind of block can't do without, and the type it has to be.
const NEEDS: Record<(typeof KINDS)[number], [field: string, type: "string" | "array"][]> = {
  markdown: [["text", "string"]],
  table: [["columns", "array"], ["rows", "array"]],
  board: [["lanes", "array"]],
  form: [["fields", "array"]],
  images: [["paths", "array"]],
  html: [["html", "string"]],
  url: [["url", "string"]],
};
const MAX_HTML = 200_000;
const MAX_TEXT = 50_000;
// How many of each list a block holds. Input over one is refused rather than cut, so nothing the agent
// sends goes missing without it hearing.
const MAX = { columns: 20, rows: 500, lanes: 8, cards: 100, fields: 200, options: 50, paths: 8 };
const MAX_SEND = 4000;
// A page can carry a lot of HTML, so only the few used last stay in memory.
const KEEP_PAGES = 8;

const blockSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: `Short id of at most ${MAX_ID} characters, so set_block can replace this block later. A block without one is named by its position: b1, b2 and so on` },
    kind: { type: "string", enum: [...KINDS, ...Object.keys(ALIASES)], description: "Each kind takes its content in the fields named here. markdown (text works too): text. table: columns and rows; the user can sort by any column (to compare options, give each option a column or a row). board: lanes of cards, for status or a plan. form: fields the user fills in; their answers arrive as their next message. images: local pictures or videos side by side, in paths; a video plays with controls. html: any HTML fragment in html, with <style> and <script>, for what the other kinds can't show (diagrams, charts, interactive views); it runs walled off from Switchyard and gets the theme but none of the app's own classes: style with CSS variables (--bg0, --panel2, --line, --text, --muted, --green, --amber, --red, --blue, --font, --font-mono); it can call switchyard.send(text) to offer the user a message they confirm before it goes. url: a live web page at url, such as a local dev server, to preview UI as it really renders; a site that refuses to be framed shows blank, so use a screenshot in images instead." },
    title: { type: "string", description: "Heading shown above the block" },
    text: { type: "string", maxLength: MAX_TEXT, description: `markdown: the text, at most ${MAX_TEXT} characters` },
    columns: { type: "array", items: { type: "string" }, maxItems: MAX.columns, description: `table: column headings, at most ${MAX.columns}` },
    rows: { type: "array", maxItems: MAX.rows, items: { type: "array", maxItems: MAX.columns, items: { type: ["string", "number", "boolean", "null"] } }, description: `table: one array of cells per row, at most ${MAX.rows} rows. Cells take inline markdown, so [text](https://…) is a link that opens in a new tab` },
    lanes: {
      type: "array",
      maxItems: MAX.lanes,
      description: `board: columns of cards, e.g. To do / Doing / Done; at most ${MAX.lanes} lanes of ${MAX.cards} cards`,
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          cards: { type: "array", maxItems: MAX.cards, items: { type: "object", properties: { title: { type: "string", description: "Inline markdown, so [text](https://…) makes the title a link that opens in a new tab, e.g. to the PR or issue" }, note: { type: "string", description: "Inline markdown, like the title" }, tag: { type: "string", description: "Short label on the card, e.g. a PR number or owner" }, tone: { type: "string", enum: TONES } }, required: ["title"] } },
        },
        required: ["label", "cards"],
      },
    },
    fields: {
      type: "array",
      maxItems: MAX.fields,
      description: `form: the fields, in order, at most ${MAX.fields}`,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          label: { type: "string" },
          type: { type: "string", enum: FIELD_TYPES },
          options: { type: "array", items: { type: "string" }, maxItems: MAX.options, description: `select and radio: the choices, at most ${MAX.options}` },
          value: { type: ["string", "number", "boolean"], description: "Starting value" },
          min: { type: "number" }, max: { type: "number" }, step: { type: "number" },
          help: { type: "string", description: "One line under the field" },
        },
        required: ["name", "label"],
      },
    },
    submit: { type: "string", description: "form: the send button's label" },
    paths: { type: "array", items: { type: "string" }, maxItems: MAX.paths, description: `images: absolute paths to local PNG, JPEG, WebP or GIF pictures, or WebM or MP4 videos, at most ${MAX.paths}` },
    html: { type: "string", maxLength: MAX_HTML, description: `html: the fragment, at most ${MAX_HTML} characters` },
    url: { type: "string", description: "url: an http or https address" },
    height: { type: "number", description: "html: fixed height in pixels; by default the block grows to fit. url: height in pixels, 600 by default" },
  },
  required: ["kind"],
  additionalProperties: false,
  // "if" needs kind present too: a properties check passes on an object without the property, so
  // a block missing kind would be told it needs every kind's field at once.
  allOf: [...KINDS.map((kind) => [kind, kind] as const), ...Object.entries(ALIASES)].map(([name, kind]) => ({ if: { properties: { kind: { const: name } }, required: ["kind"] }, then: { required: NEEDS[kind].map(([f]) => f) } })),
} as const;

// set_block takes one block. Agents often send it wrapped as {block: {…}}, so that shape is taken too:
// the block inside is checked like an entry in blocks, and only its id and title can sit beside it, so
// one call can't mix the two shapes.
const setBlockSchema = {
  ...blockSchema,
  properties: { ...blockSchema.properties, block: { ...blockSchema, description: "The block, when it's sent wrapped instead of as the input itself" } },
  required: [],
  if: { required: ["block"] },
  then: { properties: { id: {}, title: {}, block: {} }, additionalProperties: false },
  else: { required: ["kind"] },
} as const;

const pageSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "What the page shows" },
    blocks: { type: "array", items: blockSchema, minItems: 1, maxItems: MAX_BLOCKS },
  },
  required: ["title", "blocks"],
} as const;

const safeId = (s: string) => s.replace(/[^\w.-]/g, "_");
const folder = (sessionId: string) => join(DIR, sessionId.replace(/[^\w-]/g, "_"));
const str = (v: unknown, max: number) => (v == null ? "" : String(v)).slice(0, max);
const opt = (v: unknown, max: number) => (v == null || v === "" ? undefined : str(v, max));

function read(sessionId: string, instanceId: string): Page | null {
  const path = join(folder(sessionId), `${safeId(instanceId)}.json`);
  if (!existsSync(path)) return null;
  try {
    const p = JSON.parse(readFileSync(path, "utf8"));
    return p?.sessionId === sessionId && Array.isArray(p.blocks) ? p : null;
  } catch (e) {
    console.error(`switchyard: can't read page ${path}: ${(e as Error).message}`);
    return null;
  }
}

export class Pages {
  private readonly onSend: (sessionId: string, text: string, label: string) => Promise<void>;
  private readonly onChange: (sessionId: string, instanceId: string) => void;
  /** Whether each page asked about exists, so session summaries don't read the disk on every update. */
  private readonly known = new Map<string, boolean>();
  /** The pages used most recently, oldest first. */
  private readonly recent = new Map<string, Page>();

  constructor(onSend: (sessionId: string, text: string, label: string) => Promise<void>, onChange: (sessionId: string, instanceId: string) => void) {
    this.onSend = onSend;
    this.onChange = onChange;
  }

  readonly canvas = sdk.createCanvas({
    id: "page",
    displayName: "Page",
    description: "A page beside the chat for anything better seen than read: sortable tables, comparisons, status boards, plans, diagrams, charts, mockups, live previews of a local page, images, or a form whose answers arrive as the user's next message. Prefer it to long tables or lists in chat. Open it with input like {\"title\": \"Builds\", \"blocks\": [{\"kind\": \"table\", \"id\": \"runs\", \"columns\": [\"Job\", \"Result\"], \"rows\": [[\"build\", \"passed\"]]}]}. A block needs a kind (not type), and its title is optional. Each kind keeps its content in its own field: text for markdown, columns and rows for table, lanes for board, fields for form, paths for images, html for html (free HTML with scripts), and url for url. Give a block an id if you'll change it later. A block without one is named by its position: b1, b2 and so on. To change or add one block, call set_block with that block as the input, like {\"id\": \"runs\", \"kind\": \"table\", \"columns\": [...], \"rows\": [...]}. With an id, it replaces the block with that id, or adds it at the end if there's none. Without one, it always adds the block at the end and replies with its new id. It never finds a block by position. Opening the same instanceId again, or calling set_page, replaces the whole page, dropping any block left out.",
    inputSchema: pageSchema as any,
    actions: [
      {
        name: "set_page",
        description: "Replace the whole page, dropping any block left out. Use it only to start over; to change or add one block, use set_block.",
        inputSchema: pageSchema as any,
        handler: (ctx) => {
          if (!this.replace(ctx.sessionId, ctx.instanceId, ctx.input)) throw new sdk.CanvasError("not_found", "This canvas is no longer open.");
          return "Updated.";
        },
      },
      {
        name: "set_block",
        description: "Change or add one block, leaving the rest of the page as it is. Prefer sending the block itself as the input, with the same fields as an entry in blocks, like {\"id\": \"runs\", \"kind\": \"markdown\", \"text\": \"...\"}. With an id, it replaces the block with that id, or adds it at the end if there's none. Without one, it always adds the block at the end and replies with its new id. It never finds a block by position. Use it to keep a board or table current as work moves.",
        inputSchema: setBlockSchema as any,
        handler: (ctx) => {
          const done = this.setBlock(ctx.sessionId, ctx.instanceId, ctx.input);
          if (!done) throw new sdk.CanvasError("not_found", "This canvas is no longer open.");
          return done;
        },
      },
      {
        name: "get_input",
        description: "The answers the user last sent from each form on the page.",
        handler: (ctx) => ({ submitted: this.page(ctx.sessionId, ctx.instanceId)?.submitted ?? {} }),
      },
    ],
    open: (ctx) => {
      const page = this.open(ctx.sessionId, ctx.instanceId, ctx.input);
      return { url: Pages.url(ctx.sessionId, ctx.instanceId), title: page.title };
    },
  });

  /**
   * The page an open shows. Like a Choices board, a reopen (`reopen` in the input) and a resumed
   * runtime opening the canvas again with any input it was opened with before keep the page as it is
   * now; any other input starts a new page.
   */
  open(sessionId: string, instanceId: string, input: unknown): Page {
    const parsed = parse(input, sessionId);
    const opened = createHash("sha256").update(JSON.stringify(parsed)).digest("hex").slice(0, 16);
    const was = this.page(sessionId, instanceId);
    const seen = was ? [was.opened, ...(was.seen ?? [])].filter((h): h is string => !!h) : [];
    const page = was && ((input as any)?.reopen || seen.includes(opened)) ? was : { ...parsed, opened, seen: seen.slice(0, 20), rev: (was?.rev ?? 0) + 1 };
    this.save(instanceId, page);
    return page;
  }

  replace(sessionId: string, instanceId: string, input: unknown): boolean {
    const was = this.page(sessionId, instanceId);
    if (!was) return false;
    this.save(instanceId, { ...parse(input, sessionId), opened: was.opened, seen: was.seen, rev: (was.rev ?? 0) + 1 });
    return true;
  }

  /** set_block's reply, saying which block it replaced or added, or undefined when the page isn't open. */
  setBlock(sessionId: string, instanceId: string, input: unknown): string | undefined {
    const was = this.page(sessionId, instanceId);
    if (!was) return undefined;
    const given = unwrapped(input);
    const block = parseBlock(given, was.blocks.length);
    // Only an id the input gives can replace a block, and only the block with that whole id, since a page
    // opened with a repeated id can hold one longer than the MAX_ID characters parseBlock keeps. A block
    // without an id is always added, under an id no block on the page has: the one its position would give
    // may already be taken.
    block.id = given.id ? String(given.id) : "";
    const at = block.id ? was.blocks.findIndex((b) => b.id === block.id) : -1;
    if (at < 0 && block.id.length > MAX_ID) throw new sdk.CanvasError("invalid_input", `No block on the page has this ${block.id.length}-character id, and a new block's id can be at most ${MAX_ID} characters. Opening a page cuts a longer id to its first ${MAX_ID}.`);
    if (at < 0 && was.blocks.length >= MAX_BLOCKS) throw new sdk.CanvasError("invalid_input", `This page already has the most blocks it takes (${MAX_BLOCKS}). Replace one by its id, or open a second page.`);
    block.id ||= freeId(new Set(was.blocks.map((b) => b.id)), was.blocks.length + 1);
    const blocks = at < 0 ? [...was.blocks, block] : was.blocks.map((b, i) => (i === at ? block : b));
    this.save(instanceId, { ...was, blocks, rev: (was.rev ?? 0) + 1 });
    return at < 0 ? `Added block "${block.id}" at the end.` : `Replaced block "${block.id}".`;
  }

  static url(sessionId: string, instanceId: string): string {
    return `http://127.0.0.1:${PORT}/ui/page.html?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(instanceId)}`;
  }

  has(sessionId: string, instanceId: string): boolean {
    return this.known.get(`${sessionId}/${instanceId}`) ?? !!this.page(sessionId, instanceId);
  }

  page(sessionId: string, instanceId: string): Page | undefined {
    const key = `${sessionId}/${instanceId}`;
    const p = this.recent.get(key) ?? (this.known.get(key) === false ? null : read(sessionId, instanceId));
    if (!p) { this.known.set(key, false); return undefined; }
    this.remember(key, p);
    return p;
  }

  /** A file the page itself lists, so the page can only ever load what the agent put on it. */
  imagePath(sessionId: string, instanceId: string, blockId: string, n: number): string | undefined {
    return this.page(sessionId, instanceId)?.blocks.find((b) => b.id === blockId && b.kind === "images")?.paths?.[n];
  }

  /**
   * Sends a form's answers to the session, and remembers them once they're there. Only the form's own
   * fields go, and a select or radio only with one of its choices. `shown` is the form as the page
   * showed it, so answers to a form the agent has just changed aren't sent, while changes elsewhere
   * on the page don't get in the way.
   */
  async submit(sessionId: string, instanceId: string, blockId: string, values: Record<string, unknown>, shown: unknown): Promise<void> {
    const p = this.page(sessionId, instanceId);
    const form = p?.blocks.find((b) => b.id === blockId && b.kind === "form");
    if (!p || !form?.fields) throw new Error("no such form");
    if (JSON.stringify(shown) !== JSON.stringify(form)) throw new Error("the form changed, so check it and send again");
    const answers: Record<string, string> = {};
    for (const f of form.fields) {
      if (!Object.hasOwn(values, f.name)) continue;
      const v = f.type === "checkbox" ? (values[f.name] ? "yes" : "no") : str(values[f.name], 4000).trim();
      if (f.options && v && !f.options.includes(v)) throw new Error(`"${v}" isn't one of ${f.label}'s choices`);
      answers[f.name] = v;
    }
    const lines = form.fields.filter((f) => Object.hasOwn(answers, f.name)).map((f) => `- ${/[?:]$/.test(f.label) ? f.label : `${f.label}:`} ${answers[f.name] || "(blank)"}`);
    const where = form.title ? `${form.title}, on the "${p.title}" page` : `the "${p.title}" page`;
    await this.onSend(sessionId, `My answers to ${where}:\n${lines.join("\n")}`, lines.map((l) => l.slice(2)).join(", "));
    const now = this.page(sessionId, instanceId);
    if (now) this.save(instanceId, { ...now, submitted: { ...now.submitted, [blockId]: answers } }, false);
  }

  /** Sends what an HTML block offered once the user confirmed it, saying where it came from. */
  async send(sessionId: string, instanceId: string, blockId: string, text: string): Promise<void> {
    const p = this.page(sessionId, instanceId);
    const block = p?.blocks.find((b) => b.id === blockId && b.kind === "html");
    if (!p || !block) throw new Error("no such block");
    const body = str(text, MAX_SEND).trim();
    if (!body) throw new Error("nothing to send");
    await this.onSend(sessionId, `From the "${p.title}" page${block.title ? ` (${block.title})` : ""}: ${body}`, body);
  }

  private remember(key: string, page: Page): void {
    this.known.set(key, true);
    this.recent.delete(key);
    this.recent.set(key, page);
    if (this.recent.size > KEEP_PAGES) this.recent.delete(this.recent.keys().next().value!);
  }

  /** `announce` is false when only what the user sent changed, so the page doesn't redraw under them. */
  private save(instanceId: string, page: Page, announce = true): void {
    const dir = folder(page.sessionId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${safeId(instanceId)}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(page));
    renameSync(`${file}.tmp`, file);
    this.remember(`${page.sessionId}/${instanceId}`, page);
    if (announce) this.onChange(page.sessionId, instanceId);
  }
}

function parse(input: unknown, sessionId: string): Page {
  const i = (input ?? {}) as any;
  const raw = Array.isArray(i.blocks) ? i.blocks : [];
  if (!raw.length) throw new sdk.CanvasError("invalid_input", "Give at least one block.");
  if (raw.length > MAX_BLOCKS) throw new sdk.CanvasError("invalid_input", `A page takes at most ${MAX_BLOCKS} blocks, and this one has ${raw.length}. Combine some, or open a second page.`);
  const blocks = raw.map((b: unknown, n: number) => parseBlock(b, n));
  // Two blocks with one id would leave set_block and form answers unsure which is meant. Don't change how
  // blocks are named, here or in parseBlock: open knows a resumed runtime's replay of its first input by a
  // hash of the parsed page, so a saved page would stop matching it and lose its later blocks.
  const ids = new Set<string>();
  for (const b of blocks) { while (ids.has(b.id)) b.id = `${b.id}_`; ids.add(b.id); }
  return { sessionId, title: str(i.title || "Page", 120), blocks };
}

/** The first of b<from>, b<from + 1> and so on that isn't in `taken`. */
function freeId(taken: Set<string>, from: number): string {
  let n = from;
  while (taken.has(`b${n}`)) n++;
  return `b${n}`;
}

/**
 * set_block's input as one block. A block sent as {block: {…}} is taken out. Only its id and title can
 * sit beside it, and one given both there and inside has to match, so a call can't name two blocks.
 */
function unwrapped(input: unknown): Record<string, unknown> {
  const i = (input ?? {}) as Record<string, unknown>;
  if (!Object.hasOwn(i, "block")) return i;
  const block = i.block;
  if (!block || typeof block !== "object" || Array.isArray(block)) throw new sdk.CanvasError("invalid_input", "block must be an object holding the block's fields, like an entry in blocks.");
  const beside = Object.keys(i).filter((k) => !["block", "id", "title"].includes(k));
  if (beside.length) throw new sdk.CanvasError("invalid_input", `set_block got ${beside.map((k) => `"${k}"`).join(", ")} beside block, where only id and title can go. Send the block's fields as the input itself or inside block, not both. set_block finds the block to replace by its id, not its position.`);
  const out: Record<string, unknown> = { ...block };
  for (const k of ["id", "title"]) {
    if (i[k] === undefined) continue;
    if (out[k] !== undefined && out[k] !== i[k]) throw new sdk.CanvasError("invalid_input", `set_block got two ${k}s: ${JSON.stringify(i[k])} beside block and ${JSON.stringify(out[k])} inside it. Give the ${k} once.`);
    out[k] = i[k];
  }
  return out;
}

function parseBlock(input: unknown, n: number): Block {
  const b = (input ?? {}) as any;
  const kind = KINDS.includes(b.kind) ? b.kind : Object.hasOwn(ALIASES, b.kind) ? ALIASES[b.kind] : undefined;
  if (!kind) throw new sdk.CanvasError("invalid_input", `A block's kind must be one of ${KINDS.join(", ")}.`);
  const which = `Block ${n + 1} (${kind}${typeof b.id === "string" && b.id ? `, id "${b.id}"` : ""})`;
  checkFields(b, kind, which);
  // Refuses a list longer than a block shows, naming the limit, instead of quietly dropping the rest.
  const list = (v: unknown, max: number, what: string, fix: string): any[] => {
    const a = Array.isArray(v) ? v : [];
    if (a.length > max) throw new sdk.CanvasError("invalid_input", `${which} has ${a.length} ${what}, and the most it takes is ${max}. ${fix}`);
    return a;
  };
  const long = (v: unknown, max: number, what: string) => {
    if (typeof v === "string" && v.length > max) throw new sdk.CanvasError("invalid_input", `${which}'s ${what} is ${v.length} characters, and the most it takes is ${max}. Split it across more blocks.`);
  };
  // Refuses a lane, card, row or field the input schema wouldn't take, since it would otherwise show
  // as a blank lane, an untitled card or "[object Object]".
  const refuse = (what: string) => new sdk.CanvasError("invalid_input", `${which}'s ${what}.`);
  const block: Block = { id: str(b.id || `b${n + 1}`, MAX_ID), kind, title: opt(b.title, 200) };
  if (kind === "markdown") { long(b.text, MAX_TEXT, "text"); block.text = str(b.text, MAX_TEXT); }
  if (kind === "table") {
    block.columns = list(b.columns, MAX.columns, "columns", "Split it into more tables.").map((c: unknown, k: number) => {
      if (typeof c !== "string") throw refuse(`column ${k + 1} isn't a string`);
      return str(c, 120);
    });
    block.rows = list(b.rows, MAX.rows, "rows", "Split it into more tables.").map((r: unknown, k: number) => {
      if (!Array.isArray(r)) throw refuse(`row ${k + 1} isn't an array. Give each row as an array of cells, one per column`);
      return list(r, MAX.columns, `cells in row ${k + 1}`, "Split it into more tables.").map((c) => {
        if (c !== null && typeof c === "object") throw refuse(`row ${k + 1} has a cell that's an object or array. A cell is text, a number, true, false or null`);
        return str(c, 2000);
      });
    });
  }
  if (kind === "board") {
    block.lanes = list(b.lanes, MAX.lanes, "lanes", "Merge some lanes, or use a second board.").map((l: any, k: number) => {
      if (typeof l?.label !== "string" || !Array.isArray(l?.cards)) throw refuse(`lane ${k + 1} needs "label" (a string) and "cards" (an array)`);
      const label = str(l.label, 80);
      return {
        label,
        cards: list(l.cards, MAX.cards, `cards in lane "${label}"`, "Use a second board, or a table.").map((c: any, j: number) => {
          if (typeof c?.title !== "string") throw refuse(`card ${j + 1} in lane "${label}" needs "title" (a string)`);
          return { title: str(c.title, 200), note: opt(c.note, 600), tag: opt(c.tag, 40), tone: TONES.includes(c.tone) ? c.tone : undefined };
        }),
      };
    });
  }
  if (kind === "form") {
    const names = new Set<string>();
    block.fields = list(b.fields, MAX.fields, "fields", "Split them across more form blocks.").map((f: any, k: number): Field => {
      if (typeof f?.name !== "string" || typeof f?.label !== "string") throw refuse(`field ${k + 1} needs "name" and "label" (strings)`);
      if (f.type !== undefined && !FIELD_TYPES.includes(f.type)) throw refuse(`field "${f.name}" has type ${JSON.stringify(f.type)}, which isn't one of ${FIELD_TYPES.join(", ")}`);
      let name = str(f.name || `f${k + 1}`, 60);
      while (names.has(name)) name = `${name}_`;
      names.add(name);
      const type = f.type ?? (Array.isArray(f.options) ? "select" : "text");
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      return {
        name, label: str(f?.label || name, 120), type,
        options: type === "select" || type === "radio" ? list(f?.options, MAX.options, `options in field "${name}"`, "Use checkboxes, or a text field.").map((o: unknown) => str(o, 200)) : undefined,
        value: ["string", "number", "boolean"].includes(typeof f?.value) ? (typeof f.value === "string" ? f.value.slice(0, 4000) : f.value) : undefined,
        min: num(f?.min), max: num(f?.max), step: num(f?.step), help: opt(f?.help, 300),
      };
    });
    block.submit = opt(b.submit, 60);
  }
  if (kind === "images") {
    block.paths = list(b.paths, MAX.paths, "paths", "Split them across more images blocks.");
    const bad = block.paths.find((p: unknown) => !(typeof p === "string" && isAbsolute(p) && mediaType(p)));
    if (bad !== undefined) throw new sdk.CanvasError("invalid_input", `${which} can't show ${JSON.stringify(bad)}: each path must be an absolute path to a PNG, JPEG, WebP, GIF, WebM or MP4 file.`);
  }
  if (kind === "html" || kind === "url") {
    if (typeof b.height === "number" && b.height >= 40) block.height = Math.min(b.height, 4000);
  }
  if (kind === "html") { long(b.html, MAX_HTML, "html"); block.html = str(b.html, MAX_HTML); }
  if (kind === "url") block.url = framable(b.url);
  return block;
}

/**
 * Refuses a block missing the field its kind shows, or carrying one the page doesn't know, since the
 * page would otherwise render empty and the agent would never find out.
 */
function checkFields(b: Record<string, unknown>, kind: (typeof KINDS)[number], which: string): void {
  const needs = NEEDS[kind];
  const want = needs.map(([f, type]) => `"${f}" (${type === "array" ? "an array" : "a string"})`).join(" and ");
  const unknown = Object.keys(b).filter((k) => !Object.hasOwn(blockSchema.properties, k));
  if (unknown.length) throw new sdk.CanvasError("invalid_input", `${which} has unknown ${unknown.length > 1 ? "properties" : "property"} ${unknown.map((k) => `"${k}"`).join(", ")}. A ${kind} block takes ${want}.`);
  const missing = needs.filter(([f, type]) => (type === "array" ? !Array.isArray(b[f]) : typeof b[f] !== "string"));
  if (missing.length) throw new sdk.CanvasError("invalid_input", `${which} needs ${want}.`);
}

/**
 * An address a url block may show. The frame gets its own site's origin, so Switchyard's own address
 * is refused: framed there, a page would have the same powers as Switchyard's own pages.
 */
function framable(v: unknown): string {
  let u: URL;
  try { u = new URL(String(v ?? "")); } catch { throw new sdk.CanvasError("invalid_input", "A url block needs a full http or https address."); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new sdk.CanvasError("invalid_input", "A url block needs a full http or https address.");
  const local = ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"].includes(u.hostname) || u.hostname.endsWith(".localhost");
  if (local && Number(u.port || (u.protocol === "https:" ? 443 : 80)) === PORT) throw new sdk.CanvasError("invalid_input", "A url block can't show Switchyard itself.");
  return u.href.slice(0, 2000);
}
