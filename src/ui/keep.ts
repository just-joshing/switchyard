// What a reload would lose. Switchyard reloads itself for a UI update only while you're away from the
// window and none of this is true, so you come back to the new version with nothing missing.

// Things that live only on screen: a thread scrolled away from its end, a picture not saved yet.
// Each says, in words, why it holds off a reload.
const held = new Map<unknown, string>();
export const hold = (what: unknown, on = true, why = "something on screen isn't saved yet") => { if (on) held.set(what, why); else held.delete(what); };

// A message or answer on its way to the broker isn't anywhere a reload could bring it back from.
let sending = 0;
export const sendingWhile = <T>(p: Promise<T>): Promise<T> => {
  sending++;
  return p.finally(() => sending--);
};

const TYPED = new Set(["text", "search", "url", "email", "number", "password", ""]);

// Message boxes keep their own text, so only typing anywhere else counts, canvases included. The
// status popup is a dialog too, but closing it loses nothing.
const typedOrOpen = (doc: Document): string | undefined => {
  if (doc.querySelector('[role="dialog"]:not(.status-pop), dialog[open]')) return "a dialog is open";
  for (const el of doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
    if (el.closest(".composer, form.new") || (el instanceof HTMLInputElement && !TYPED.has(el.type))) continue;
    if (el.value.trim() && el.value !== el.defaultValue) return doc === document ? "you've typed in a field outside the message box" : "you've typed in a canvas";
  }
  for (const frame of doc.querySelectorAll("iframe")) {
    try {
      const why = frame.contentDocument && typedOrOpen(frame.contentDocument);
      if (why) return why;
    } catch {}
  }
  return undefined;
};

/** Why a reload now would lose something, or undefined if it wouldn't. */
export const holdReason = (): string | undefined =>
  held.values().next().value ?? (sending > 0 ? "a message is still on its way" : typedOrOpen(document));
export const wouldLose = (): boolean => !!holdReason();

// Pictures waiting in a message box, kept in IndexedDB because a few screenshots overflow localStorage.
export interface StoredPicture { name: string; mimeType: string; data: string }
let db: Promise<IDBDatabase> | undefined;
const store = <T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  db ??= new Promise((ok, fail) => {
    const open = indexedDB.open("switchyard", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("pictures");
    open.onsuccess = () => ok(open.result);
    open.onerror = () => fail(open.error);
  });
  return db.then((d) => new Promise<T>((ok, fail) => {
    const tx = d.transaction("pictures", mode);
    const req = use(tx.objectStore("pictures"));
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => fail(tx.error);
  }));
};
export const loadPictures = (key: string): Promise<StoredPicture[]> => store<StoredPicture[] | undefined>("readonly", (s) => s.get(key)).then((p) => p ?? [], () => []);
export const savePictures = (key: string, pictures: StoredPicture[]): Promise<unknown> =>
  store<unknown>("readwrite", (s) => (pictures.length ? s.put(pictures.map(({ name, mimeType, data }) => ({ name, mimeType, data })), key) : s.delete(key)) as IDBRequest<unknown>);
