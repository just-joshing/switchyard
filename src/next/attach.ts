// Pasting, dropping and attaching pictures and files in a message box. Pictures go with the message
// and are kept with its draft; any other file or folder goes into the text as its path.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { call } from "./api.ts";
import { hold } from "../ui/keep.ts";
import { insertAt, marker, named, pictureUrl, readPicture, rejoin, withoutMarker, type Picture } from "./pictures.ts";

export interface Attach {
  pictures: Picture[];
  setPictures: (update: (cur: Picture[]) => Picture[]) => void;
  /** Puts a message taken back into the box, ahead of anything written since. */
  restore: (text: string, images: Picture[]) => void;
  /** Drops a picture and its marker from the text. */
  remove: (p: Picture) => void;
  /** Handlers for the box: paste and drop on the form, the attach button and its hidden input. */
  onPaste: (e: ClipboardEvent) => void;
  onDrop: (e: DragEvent) => void;
  button: unknown;
  shown: unknown;
}

/**
 * `key` is where the pictures are kept between visits; `edit` changes the box's text from what it is
 * now and keeps the draft; `say` shows a problem under the box.
 */
export function useAttach(key: string, box: { current: HTMLTextAreaElement | null }, edit: (update: (cur: string) => string) => void, say: (text: string) => void): Attach {
  const [pictures, setNow] = useState<Picture[]>(() => JSON.parse(sessionStorage.getItem(key) ?? "[]"));
  const [kept, setKept] = useState(true);
  const latest = useRef(pictures);
  latest.current = pictures;
  const input = useRef<HTMLInputElement>(null);
  // Pictures too big to keep go with the box, so they stop holding off a reload once it's gone.
  useEffect(() => () => hold(key, false), [key]);
  const setPictures = (update: (cur: Picture[]) => Picture[]) => setNow((cur) => {
    const next = update(cur);
    try {
      next.length ? sessionStorage.setItem(key, JSON.stringify(next)) : sessionStorage.removeItem(key);
      setKept(true);
      hold(key, false);
    } catch {
      // An older, smaller set would otherwise come back after a reload in place of these.
      sessionStorage.removeItem(key);
      setKept(false);
      hold(key, true, "a picture is too big to keep across a reload");
    }
    return next;
  });

  const insert = (added: string, pasting: boolean) => {
    const el = box.current;
    let caret = 0;
    edit((cur) => {
      const focused = el && document.activeElement === el;
      const r = insertAt(cur, focused ? el.selectionStart : cur.length, focused ? el.selectionEnd : cur.length, added, pasting);
      caret = r.caret;
      return r.text;
    });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(caret, caret); });
  };
  // The browser never sees a file's path, so the broker looks each one up; one it can't pin down
  // goes in by name.
  const add = async (files: Iterable<File>, pasted = false, folders: string[] = []) => {
    const all = [...files].filter((f) => !folders.includes(f.name));
    const images = all.filter((f) => f.type.startsWith("image/"));
    const others = all.filter((f) => !f.type.startsWith("image/"));
    const names = [...others.map((f) => f.name), ...folders];
    const found: (string | null)[] = names.length
      ? (await call("POST", "locate", { files: others.map((f) => ({ name: f.name, size: f.size, modified: f.lastModified })), folders }).catch(() => ({ paths: [] }))).paths
      : [];
    const lost = names.filter((_, i) => !found[i]);
    if (lost.length) say(`Couldn't find where ${lost.join(", ")} ${lost.length === 1 ? "is" : "are"}, so only the name went in. Swap in the full path.`);
    const read = await Promise.all(images.map(readPicture)).catch(() => { say("Couldn't read that picture."); return []; });
    const added = named(latest.current, read, pasted);
    setPictures((cur) => [...cur, ...added]);
    const paths = names.map((n, i) => found[i] ?? n).map((p) => (/\s/.test(p) ? `"${p}"` : p));
    if (added.length || paths.length) insert([...added.map(marker), ...paths].join(" "), pasted);
  };
  const remove = (p: Picture) => {
    setPictures((cur) => cur.filter((x) => x !== p));
    edit((cur) => withoutMarker(cur, p));
  };

  // It reads the latest pictures from a ref, since it's called from an event handler set up on the first render.
  const restore = (text: string, images: Picture[]) => {
    const back = rejoin(latest.current, images, text);
    setPictures((cur) => [...back.pictures, ...cur]);
    edit((cur) => (cur.trim() ? `${back.text}\n\n${cur}` : back.text));
  };

  return {
    pictures, setPictures, restore, remove,
    onPaste: (e) => { const files = e.clipboardData?.files; if (files?.length) { e.preventDefault(); add(files, true); } },
    onDrop: (e) => {
      e.preventDefault();
      const dt = e.dataTransfer;
      if (dt) add(dt.files, false, [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((x) => x?.isDirectory).map((x) => x!.name));
    },
    button: html`<button type="button" class="ghost small attach" title="Attach pictures or files. You can also paste or drop them here." aria-label="Attach pictures or files" onClick=${() => input.current?.click()}>📎</button>
      <input ref=${input} type="file" multiple hidden onChange=${(e: any) => { add(e.target.files); e.target.value = ""; }} />`,
    shown: pictures.length > 0 && html`<ul class="pictures" aria-label="Pictures going with it">
      ${pictures.map((p) => html`<li key=${p.name} title=${p.name}><img src=${pictureUrl(p)} alt=${p.name} />
        <button type="button" class="ghost small" aria-label=${`Remove ${p.name}`} onClick=${() => remove(p)}>×</button></li>`)}
      ${!kept && html`<li class="muted">Too big to keep if you leave this page</li>`}
    </ul>`,
  };
}
