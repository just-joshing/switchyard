// The Shell panel: a login shell on the Mac, in the browser. xterm.js draws it; the broker joins
// the panel's WebSocket (/api/shell) to the shell server, which owns the shell (src/shells/main.ts).
// The panel can close and reopen, the page can reload and the broker can restart: the shell keeps
// running, and the panel attaches to it again.
import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "htm/preact";
import { keySequence, withCtrl } from "./shell-keys.ts";
import { askOk } from "./dialog.ts";

interface ShellInfo { id: string; cwd: string; title?: string; createdAt: string; clients: number }

// Per window tab, so the Mac's window and a phone can each stay on their own shell.
const SHELL_KEY = "switchyard:shell";
const HEIGHT_KEY = "switchyard:shell-height";

let xterm: Promise<{ Terminal: any; FitAddon: any }> | undefined;
/** xterm.js, loaded the first time a panel opens, from Switchyard itself rather than a CDN. */
function loadXterm() {
  if (!document.querySelector("link[data-xterm]")) {
    const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/vendor/xterm.css" });
    css.dataset.xterm = "";
    document.head.append(css);
  }
  return (xterm ??= Promise.all([import("/vendor/xterm.mjs" as string), import("/vendor/xterm-fit.mjs" as string)])
    .then(([x, f]) => ({ Terminal: x.Terminal, FitAddon: f.FitAddon }))
    .catch((e) => { xterm = undefined; throw e; }));
}

/** The terminal's colours, from the Switchyard theme in use. */
function themeColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: v("--bg0"), foreground: v("--text"), cursor: v("--blue"), cursorAccent: v("--bg0"),
    selectionBackground: v("--accent-line"), red: v("--red"), green: v("--green"), yellow: v("--amber"), blue: v("--blue"),
  };
}

const folderName = (cwd: string) => cwd.replace(/\/+$/, "").split("/").pop() || cwd;
const label = (s: ShellInfo) => (s.title && s.title !== folderName(s.cwd) ? `${folderName(s.cwd)} — ${s.title}` : folderName(s.cwd));

type Phase = "loading" | "connecting" | "live" | "reconnecting" | "ended" | "error";

export function ShellPane({ sessionId, effortId, phone, touch, onClose }: { sessionId?: string; effortId?: string; phone: boolean; touch: boolean; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<any>(null);
  const sock = useRef<WebSocket | null>(null);
  const want = useRef<string | undefined>(sessionStorage.getItem(SHELL_KEY) ?? undefined);
  const ctrlHeld = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  const [phase, setPhase] = useState<Phase>("loading");
  const [problem, setProblem] = useState("");
  const [current, setCurrent] = useState<ShellInfo | null>(null);
  const [others, setOthers] = useState<ShellInfo[]>([]);
  const [height, setHeight] = useState(() => Number(localStorage.getItem(HEIGHT_KEY)) || 0);
  // Where a new shell starts; read when one opens, so switching sessions doesn't restart the shell.
  const place = useRef({ sessionId, effortId });
  place.current = { sessionId, effortId };
  const connectRef = useRef<(id?: string) => void>(() => {});

  const send = (msg: object) => { if (sock.current?.readyState === WebSocket.OPEN) sock.current.send(JSON.stringify(msg)); };
  const type = (d: string) => send({ t: "i", d });
  const focus = () => term.current?.focus();

  const refreshList = () => fetch("/api/shells").then((r) => r.json()).then((r) => setOthers(r.shells ?? []), () => {});

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let fit: any;
    let observer: ResizeObserver | undefined;
    const themeWatch = new MutationObserver(() => { if (term.current) term.current.options.theme = themeColors(); });

    const connect = (id?: string) => {
      clearTimeout(retry);
      const old = sock.current;
      if (old) { old.onclose = old.onmessage = null; old.close(); }
      const t = term.current;
      const q = new URLSearchParams({ cols: String(t.cols), rows: String(t.rows) });
      if (id) q.set("id", id);
      else {
        if (place.current.sessionId) q.set("session", place.current.sessionId);
        if (place.current.effortId) q.set("effort", place.current.effortId);
      }
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/shell?${q}`);
      sock.current = ws;
      let ended = false;
      setPhase((p) => (p === "live" || p === "reconnecting" ? "reconnecting" : "connecting"));
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        switch (m.t) {
          case "hello":
            failures = 0;
            want.current = m.shell.id;
            sessionStorage.setItem(SHELL_KEY, m.shell.id);
            setCurrent(m.shell);
            setProblem("");
            refreshList();
            break;
          case "screen":
            t.reset();
            t.write(m.d);
            setPhase("live");
            break;
          case "o": t.write(m.d); break;
          case "x":
            ended = true;
            want.current = undefined;
            sessionStorage.removeItem(SHELL_KEY);
            t.write(`\r\n\x1b[2m[shell ended${m.signal ? ` by signal ${m.signal}` : m.code ? ` with exit code ${m.code}` : ""}]\x1b[0m\r\n`);
            setPhase("ended");
            refreshList();
            break;
          case "error":
            ended = true;
            if (id && /ended/.test(m.error)) {
              // The shell this tab had is gone (ended, or the Mac restarted): start a fresh one.
              want.current = undefined;
              sessionStorage.removeItem(SHELL_KEY);
              connect();
              return;
            }
            setProblem(m.error);
            setPhase("error");
            break;
        }
      };
      ws.onclose = () => {
        if (stopped || ended || sock.current !== ws) return;
        // The broker restarted or the connection dropped: the shell is still running, so attach again.
        setPhase(want.current ? "reconnecting" : "error");
        if (!want.current) { setProblem("Couldn't reach Switchyard."); return; }
        retry = setTimeout(() => connect(want.current), Math.min(500 * 2 ** failures++, 10_000));
      };
    };
    connectRef.current = connect;

    Promise.resolve().then(loadXterm).then(({ Terminal, FitAddon }) => {
      if (stopped || !box.current) return;
      const css = getComputedStyle(document.documentElement);
      const t = new Terminal({
        fontFamily: css.getPropertyValue("--font-mono").trim() || "Menlo, monospace",
        fontSize: phone ? 12 : 13, scrollback: 5000, cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
        macOptionIsMeta: true, theme: themeColors(), allowProposedApi: false,
      });
      fit = new FitAddon();
      t.loadAddon(fit);
      t.open(box.current);
      term.current = t;
      t.textarea?.setAttribute("aria-label", "Shell input");
      try { fit.fit(); } catch {}
      t.onData((d: string) => {
        if (ctrlHeld.current) { ctrlHeld.current = false; setCtrl(false); d = withCtrl(d); }
        type(d);
      });
      t.onResize(({ cols, rows }: { cols: number; rows: number }) => send({ t: "r", cols, rows }));
      observer = new ResizeObserver(() => { try { fit.fit(); } catch {} });
      observer.observe(box.current);
      themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      connect(want.current);
      t.focus();
    }, (e) => { setProblem(`Couldn't load the terminal: ${e.message}`); setPhase("error"); });

    return () => {
      stopped = true;
      clearTimeout(retry);
      observer?.disconnect();
      themeWatch.disconnect();
      const ws = sock.current;
      if (ws) { ws.onclose = ws.onmessage = null; ws.close(); }
      term.current?.dispose();
      term.current = null;
    };
  }, []);

  useEffect(() => { if (height) localStorage.setItem(HEIGHT_KEY, String(height)); }, [height]);

  const openNew = () => { want.current = undefined; connectRef.current(); focus(); };
  const switchTo = (id: string) => { if (id === "new") return openNew(); want.current = id; connectRef.current(id); focus(); };
  const endShell = async () => {
    if (!current) return;
    if (!await askOk({ title: `End the shell in ${folderName(current.cwd)}?`, text: "Anything running in it stops.", ok: "End shell" })) return;
    fetch(`/api/shells/${encodeURIComponent(current.id)}`, { method: "DELETE" }).catch(() => {});
  };

  // Dragging the top edge sets the panel's height; arrow keys on it do too.
  const startDrag = (e: PointerEvent) => {
    e.preventDefault();
    const start = e.clientY;
    const from = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect().height;
    const move = (m: PointerEvent) => setHeight(clampHeight(from + start - m.clientY));
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const nudge = (e: KeyboardEvent) => {
    const by = e.key === "ArrowUp" ? 40 : e.key === "ArrowDown" ? -40 : 0;
    if (!by) return;
    e.preventDefault();
    setHeight((h) => clampHeight((h || box.current!.parentElement!.getBoundingClientRect().height) + by));
  };

  // Keys typed into the shell are the shell's: Esc mustn't close a dialog behind it, nor ? open the
  // shortcuts. ⌘ chords still reach Switchyard, as they would from the message box.
  const keepKeys = (e: KeyboardEvent) => { if (!e.metaKey) e.stopPropagation(); };

  // On-screen keys keep the focus (and a phone's keyboard) on the terminal.
  const key = (k: string) => ({
    onPointerDown: (e: Event) => e.preventDefault(),
    onClick: () => {
      if (k === "ctrl") { ctrlHeld.current = !ctrlHeld.current; setCtrl(ctrlHeld.current); focus(); return; }
      type(keySequence(k, !!term.current?.modes?.applicationCursorKeysMode));
      focus();
    },
  });

  const status = phase === "loading" ? "Loading…" : phase === "connecting" ? "Starting…" : phase === "reconnecting" ? "Reconnecting…" : phase === "ended" ? "Ended" : phase === "error" ? "Not connected" : "";
  const choices = others.some((s) => s.id === current?.id) || !current ? others : [current, ...others];

  return html`
    <section class=${`shell-pane ${phone ? "phone" : ""}`} aria-label="Shell" style=${!phone && height ? `height: ${height}px` : ""}>
      ${!phone && html`<div class="shell-grip" role="separator" aria-orientation="horizontal" aria-label="Shell height" tabindex="0" title="Drag to resize" onPointerDown=${startDrag} onKeyDown=${nudge}></div>`}
      <header class="shell-head">
        <select aria-label="Which shell" value=${phase === "ended" || phase === "error" ? "" : current?.id ?? ""} onFocus=${refreshList} onChange=${(e: any) => switchTo(e.currentTarget.value)}>
          ${(phase === "ended" || phase === "error" || !current) && html`<option value="">${current ? `${folderName(current.cwd)} (ended)` : "Shell"}</option>`}
          ${choices.map((s) => html`<option value=${s.id}>${label(s)}</option>`)}
          <option value="new">New shell here</option>
        </select>
        ${status && html`<span class=${`shell-status ${phase}`} role="status">${status}</span>`}
        <span class="grow"></span>
        ${phase === "ended" || phase === "error"
          ? html`<button class="small" onClick=${() => (phase === "error" && want.current ? connectRef.current(want.current) : openNew())}>${phase === "error" && want.current ? "Retry" : "New shell"}</button>`
          : html`<button class="ghost small" onClick=${endShell} disabled=${!current} title="End this shell and everything running in it">End</button>`}
        <button class="ghost small shell-close" aria-label="Close the Shell panel" title="Close the panel; the shell keeps running" onClick=${onClose}>×</button>
      </header>
      ${problem && html`<div class="shell-problem" role="alert">${problem}</div>`}
      <div class="shell-term" ref=${box} onClick=${focus} onKeyDown=${keepKeys}></div>
      ${(phone || touch) && html`
        <div class="shell-keys" role="toolbar" aria-label="Keys">
          <button ...${key("esc")}>Esc</button>
          <button ...${key("tab")}>Tab</button>
          <button ...${key("ctrl")} aria-pressed=${ctrl} class=${ctrl ? "on" : ""}>Ctrl</button>
          <button ...${key("ctrl-c")} aria-label="Control C">^C</button>
          <button ...${key("left")} aria-label="Left">←</button>
          <button ...${key("up")} aria-label="Up">↑</button>
          <button ...${key("down")} aria-label="Down">↓</button>
          <button ...${key("right")} aria-label="Right">→</button>
        </div>`}
    </section>`;
}

const clampHeight = (h: number) => Math.round(Math.max(120, Math.min(h, innerHeight - 120)));
