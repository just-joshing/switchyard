// The helper Switchyard adds to an add-on's page (an index.html in its folder in addons.d). The page
// runs with an origin of its own, so it can't call Switchyard's API; each call here goes to the
// window showing it, which makes the call for it, for this add-on only.
//
//   await switchyard.state()           the add-on's state, a JSON object
//   await switchyard.save({k: v})      changes it: each key replaces the old one, null removes it
//   switchyard.onState((state) => …)   called whenever the state changes, from anywhere
//   await switchyard.run(action, data) runs `addon run <action>` with data as JSON on stdin
//   await switchyard.ask(text)         offers to start a session with text; true once you agree
//   switchyard.file(path)              the address of a file in $SWITCHYARD_ADDON_FILES
(() => {
  let next = 0;
  const waiting = new Map();
  const listeners = [];
  const call = (op, args) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ type: "switchyard:addon", id, op, args }, "*");
  });
  addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== parent || !m) return;
    if (m.type === "switchyard:addon-reply") {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
    } else if (m.type === "switchyard:addon-state") {
      for (const f of listeners) f(m.state);
    } else if (m.type === "switchyard:theme") {
      document.documentElement.dataset.theme = m.theme;
    }
  });
  window.switchyard = {
    state: () => call("state"),
    save: (patch) => call("save", patch),
    onState: (fn) => { listeners.push(fn); },
    run: (action, data) => call("run", { action, data }),
    ask: (text) => call("ask", { text: String(text) }),
    file: (path) => `files/${String(path).split("/").map(encodeURIComponent).join("/")}`,
  };
})();
