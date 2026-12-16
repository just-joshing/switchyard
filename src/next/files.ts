// Local file paths a message names, like `/Users/me/report.md` or `~/Downloads/shot.png`, become
// links once the broker says the file is there, and a click previews it over the chat: pictures,
// video, PDFs, web pages, Markdown and text. On this Mac it can also open the file in its own app
// or show it in Finder. The broker serves only files the session's own messages name.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { fileName, findPaths, wholePath } from "../ui/paths.ts";
import { call, md } from "./common.ts";

interface FileInfo { path: string; kind: "image" | "video" | "pdf" | "html" | "markdown" | "text" | "other" | "folder"; size: number }

const ON_MAC = ["127.0.0.1", "localhost"].includes(location.hostname);
// Text and Markdown bigger than this open in their own app; the broker caps what it describes the same way.
const PREVIEW_TEXT_BYTES = 2 * 1024 * 1024;
const fileUrl = (sessionId: string, path: string) => `/api/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(path)}`;
const known = new Map<string, Promise<FileInfo | undefined>>();
const scanned = new WeakMap<Element, string>();

/** Turns the paths in a session's finished messages under `root` into links to the files that exist. */
export function linkFiles(root: HTMLElement, sessionId: string) {
  const found: { node: Text | HTMLElement; paths: { start: number; path: string }[] }[] = [];
  for (const box of root.querySelectorAll<HTMLElement>(".msg:not(.streaming) .md, .msg.me:not(.queued) > div")) {
    if (scanned.get(box) === box.textContent) continue;
    scanned.set(box, box.textContent ?? "");
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => (n instanceof Element && n.matches("pre, a, button, time, svg") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n instanceof HTMLElement && n.tagName === "CODE") {
        const path = wholePath(n.textContent ?? "");
        if (path) found.push({ node: n, paths: [{ start: 0, path }] });
      } else if (n instanceof Text && n.parentElement?.tagName !== "CODE") {
        const paths = findPaths(n.data);
        if (paths.length) found.push({ node: n, paths });
      }
    }
  }
  const key = (path: string) => `${sessionId}\u0000${path}`;
  const missing = [...new Set(found.flatMap((f) => f.paths.map((p) => p.path)))].filter((p) => !known.has(key(p)));
  if (missing.length) {
    const batch = call("POST", `sessions/${encodeURIComponent(sessionId)}/files`, { paths: missing }).then((r) => r.files as FileInfo[], () => [] as FileInfo[]);
    // Only files that are there stay known: one written later, or asked about when the broker was away, is asked about again.
    for (const p of missing) known.set(key(p), batch.then((files) => files.find((f) => f.path === p) ?? void known.delete(key(p))));
  }
  for (const f of found) {
    const text = f.node.textContent;
    void Promise.all(f.paths.map((p) => known.get(key(p.path))!)).then((infos) => {
      if (!f.node.isConnected || f.node.textContent !== text || f.node.parentElement?.closest("a")) return;
      // From the last path back, so splitting the text leaves the earlier offsets where they were.
      for (let i = f.paths.length - 1; i >= 0; i--) if (infos[i]) link(f.node, f.paths[i].start, sessionId, infos[i]!);
    });
  }
}

function link(node: Text | HTMLElement, start: number, sessionId: string, info: FileInfo) {
  const a = document.createElement("a");
  a.className = "file-link";
  a.href = fileUrl(sessionId, info.path);
  a.dataset.session = sessionId;
  a.dataset.file = JSON.stringify(info);
  a.title = info.kind === "folder" ? `Show ${fileName(info.path)} in Finder` : `Preview ${fileName(info.path)}`;
  if (node instanceof HTMLElement) { node.replaceWith(a); a.append(node); return; }
  const part = node.splitText(start);
  part.splitText(info.path.length);
  part.replaceWith(a);
  a.append(part);
}

let show: (v: { sessionId: string; file: FileInfo; from: HTMLElement }) => void = () => {};
// Captured before the page's link handler, so a plain click previews instead of following the link.
document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a.file-link") : null;
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  const file = JSON.parse(a.dataset.file!) as FileInfo;
  if (file.kind === "folder" && ON_MAC) void call("POST", `sessions/${encodeURIComponent(a.dataset.session!)}/open`, { path: file.path });
  else show({ sessionId: a.dataset.session!, file, from: a });
}, true);

const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

export function FileViewer() {
  const [view, setView] = useState<{ sessionId: string; file: FileInfo; from: HTMLElement } | undefined>(undefined);
  const [text, setText] = useState<string | { error: string } | undefined>(undefined);
  const [error, setError] = useState("");
  const close = useRef<HTMLButtonElement>(null);
  show = (v) => { setText(undefined); setError(""); setView(v); };
  const src = view ? fileUrl(view.sessionId, view.file.path) : "";
  const textual = !!view && (view.file.kind === "markdown" || view.file.kind === "text") && view.file.size <= PREVIEW_TEXT_BYTES;
  useEffect(() => {
    if (!view) return;
    close.current?.focus();
    const keys = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setView(undefined); } };
    document.addEventListener("keydown", keys);
    if (textual) fetch(src).then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText)))).then(setText, (e) => setText({ error: String(e.message ?? e) }));
    return () => { document.removeEventListener("keydown", keys); if (view.from.isConnected) view.from.focus(); };
  }, [view]);
  if (!view) return null;
  const { file } = view;
  const name = fileName(file.path);
  const open = (reveal: boolean) => call("POST", `sessions/${encodeURIComponent(view.sessionId)}/open`, { path: file.path, reveal }).then(() => setView(undefined), (e) => setError(e.message));
  const body = file.kind === "image" ? html`<img src=${src} alt=${name} />`
    : file.kind === "video" ? html`<video src=${src} controls autoplay></video>`
    : file.kind === "pdf" ? html`<iframe src=${src} title=${name}></iframe>`
    : file.kind === "html" ? html`<iframe src=${src} sandbox="allow-scripts" title=${name}></iframe>`
    : textual ? (text === undefined ? html`<p class="note">Loading…</p>`
      : typeof text === "object" ? html`<p class="error">Couldn't read it: ${text.error}</p>`
      : file.kind === "markdown" ? html`<div class="md text" dangerouslySetInnerHTML=${md(text)}></div>` : html`<pre class="text">${text}</pre>`)
    : html`<p class="note">No preview for this kind of file (${size(file.size)}).</p>`;
  return html`
    <div class="overlay" onClick=${() => setView(undefined)}>
      <div class="viewer" role="dialog" aria-modal="true" aria-label=${name} onClick=${(e: Event) => e.stopPropagation()}>
        <header>
          <div class="name"><strong>${name}</strong><span class="muted" title=${file.path}>${file.path}</span></div>
          ${ON_MAC ? html`<button type="button" class="small" onClick=${() => open(false)}>Open</button><button type="button" class="small" onClick=${() => open(true)}>Show in Finder</button>`
            : html`<a class="small" href=${src} download=${name} target="_blank">Download</a>`}
          <button type="button" class="small" onClick=${() => navigator.clipboard.writeText(file.path)}>Copy path</button>
          <button type="button" class="small" ref=${close} onClick=${() => setView(undefined)}>Close</button>
        </header>
        ${error && html`<p class="error" role="alert">${error}</p>`}
        <div class=${`body ${file.kind}`}>${body}</div>
      </div>
    </div>`;
}
