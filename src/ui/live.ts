// Live events from the broker over a WebSocket. Browsers allow only six ordinary connections per
// host, and several windows each holding an EventSource can use them all up, so requests (sending
// a message, loading an image) wait forever; WebSockets don't count against that limit.
//
// The broker pings every 20 seconds. A socket that stays quiet for 50 seconds is treated as dead,
// as one can be after the Mac sleeps, and replaced. Reconnects back off up to 10 seconds.
export function liveEvents(path: string, handlers: { message: (m: any) => void; open?: () => void; close?: () => void }): () => void {
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let stopped = false;

  const again = () => {
    if (stopped) return;
    clearTimeout(retry);
    retry = setTimeout(connect, Math.min(500 * 2 ** failures++, 10_000));
  };
  const retire = (ws: WebSocket) => {
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    ws.close();
    clearTimeout(quiet);
  };
  // A socket already replaced has nothing left to do; only the current one reconnects.
  const abandon = (ws: WebSocket) => {
    if (ws !== socket) return;
    retire(ws);
    handlers.close?.();
    again();
  };
  // Only one socket is ever live, so events never arrive twice.
  function connect() {
    clearTimeout(retry);
    if (socket) retire(socket);
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`);
    socket = ws;
    const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => abandon(ws), 50_000); };
    ws.onopen = () => { failures = 0; alive(); handlers.open?.(); };
    ws.onmessage = (ev) => {
      alive();
      const m = JSON.parse(ev.data);
      if (m.type !== "ping") handlers.message(m);
    };
    ws.onclose = () => abandon(ws);
  }

  connect();
  // A window coming back from sleep or the background checks in at once rather than waiting.
  const wake = () => {
    if (document.hidden || stopped || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
    failures = 0;
    connect();
  };
  document.addEventListener("visibilitychange", wake);
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(quiet);
    document.removeEventListener("visibilitychange", wake);
    if (socket) retire(socket);
  };
}
