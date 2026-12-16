// The todos a session keeps in its session.db: the work, checks and cleanup it says it still owes.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export interface Todo { title: string; status: string }

/**
 * The session's todos: counts across the whole table, what it's on now and next, and the rows in the
 * order they were added, done ones included. Past MAX rows, `items` keeps the latest done ones (at
 * least KEEP_DONE, so progress still shows) and fills the rest with the first open ones, so `now`
 * and `next` are read apart from it.
 */
export interface Todos { items: Todo[]; open: number; done: number; active: number; blocked: number; now: string[]; next?: string }

export const NO_TODOS: Todos = { items: [], open: 0, done: 0, active: 0, blocked: 0, now: [] };

const MAX = 40;
const KEEP_DONE = 8;
// A sub-agent writing the database locks it briefly. A read fails at once rather than block the
// broker, and tries again a few times after the lock has likely gone.
const RETRY_MS = 250;
const RETRIES = 4;

/** A missing database or table means none. Undefined when the read failed, so the caller keeps what it had. */
export function readTodos(file: string): Todos | undefined {
  if (!existsSync(file)) return NO_TODOS;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'todos'").get()) return NO_TODOS;
      const dated = db.prepare("SELECT 1 FROM pragma_table_info('todos') WHERE name = 'created_at'").get();
      const ORDER = dated ? "ORDER BY created_at, rowid" : "ORDER BY rowid";
      const titles = (sql: string) => db.prepare(sql).all().map((r: any) => String(r.title));
      const c = db.prepare("SELECT SUM(status = 'done') AS done, SUM(status != 'done') AS open, SUM(status = 'in_progress') AS active, SUM(status = 'blocked') AS blocked FROM todos").get() as any;
      const doneRows = Math.max(MAX - Number(c?.open ?? 0), Math.min(Number(c?.done ?? 0), KEEP_DONE));
      const open = db.prepare(`SELECT rowid FROM todos WHERE status != 'done' ${ORDER} LIMIT ${MAX - doneRows}`).all() as any[];
      const done = db.prepare(`SELECT rowid FROM todos WHERE status = 'done' ${ORDER.replace(/(created_at|rowid)/g, "$1 DESC")} LIMIT ${doneRows}`).all() as any[];
      const kept = new Set([...open, ...done].map((r) => r.rowid));
      const items = db.prepare(`SELECT rowid, title, status FROM todos ${ORDER}`).all()
        .filter((r: any) => kept.has(r.rowid)).map((r: any) => ({ title: String(r.title), status: String(r.status) }));
      const now = titles(`SELECT title FROM todos WHERE status = 'in_progress' ${ORDER} LIMIT 3`);
      const [next] = titles(`SELECT title FROM todos WHERE status = 'pending' ${ORDER} LIMIT 1`);
      return { items, open: Number(c?.open ?? 0), done: Number(c?.done ?? 0), active: Number(c?.active ?? 0), blocked: Number(c?.blocked ?? 0), now, ...(next !== undefined ? { next } : {}) };
    } finally { db.close(); }
  } catch { return undefined; }
}

/** Reads the todos into `done`, trying again while reads fail; `done` isn't called if none succeeds. Returns a cancel. */
export function readTodosRetrying(file: string, done: (todos: Todos) => void, tries = RETRIES): () => void {
  let timer: NodeJS.Timeout | undefined;
  const attempt = (left: number) => {
    const todos = readTodos(file);
    if (todos) done(todos);
    else if (left > 0) timer = setTimeout(() => attempt(left - 1), RETRY_MS);
  };
  attempt(tries);
  return () => clearTimeout(timer);
}
