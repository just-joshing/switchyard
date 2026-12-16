import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

/**
 * The Computer Use helper trusts a GitHub-signed copilot as its own host, but treats one started
 * with --headless (as every Switchyard session's runtime is) as a relay. It then asks the user to
 * approve the process that started it, and forgets the approval when it idles out. A `copilot -p`
 * run carries no such flag, so it passes without a dialog. Sessions hand Computer Use tasks to one.
 */
export const DIRECT_TOOLS = ["computer-use-exec_js", "computer-use-exec_js_reset"];

const TIMEOUT_MS = 10 * 60_000;

/** One inner session per Switchyard session, so each call continues the last one's conversation. */
export function innerSessionId(sessionId: string): string {
  const h = createHash("sha1").update(`switchyard-computer-use:${sessionId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function computerUseArgs(task: string, opts: { sessionId: string; model?: string }): string[] {
  const prompt = [
    "Another Copilot session handed you this Computer Use task. Do it with the computer-use tools,",
    "then reply with what you found and did, plainly and briefly. If you can't finish, say what stopped you.",
    "Earlier tasks in this conversation came from the same session; window bindings from them are gone.",
    "",
    `Task: ${task}`,
  ].join("\n");
  return [
    "-p", prompt, "--session-id", innerSessionId(opts.sessionId), ...(opts.model ? ["--model", opts.model] : []),
    "--available-tools", DIRECT_TOOLS.join(","), "--allow-tool", "computer-use",
    "--disable-mcp-server", "browser-use", "--disable-mcp-server", "github-mcp-server",
    "--no-ask-user", "--no-custom-instructions", "--output-format", "json",
  ];
}

/** A line of progress for one event of the inner run's JSON output, if it's worth showing. */
export function progressLine(e: any): string | undefined {
  const d = e?.data ?? {};
  if (e?.type === "tool.execution_start" && DIRECT_TOOLS.includes(d.toolName)) {
    const code = String(d.arguments?.code ?? "").replace(/\s+/g, " ").trim();
    return code ? code.slice(0, 200) : undefined;
  }
  if (e?.type === "assistant.message" && d.phase !== "final_answer" && typeof d.content === "string" && d.content.trim()) return d.content.trim().slice(0, 300);
  return undefined;
}

/**
 * Computer Use approves each app through an elicitation, which a `--no-ask-user` run declines without
 * showing anyone. So an app not yet in ~/.copilot/computer-use/approvals.json fails here, and the
 * user has to approve it once from a run that can ask.
 */
export function declinedApp(e: any): string | undefined {
  if (e?.type !== "tool.execution_complete" || e.data?.success !== false) return undefined;
  return String(e.data?.error?.message ?? "").match(/did not approve Copilot Computer Use to use (.+?)\. Nothing was performed/)?.[1];
}

export const approvalHint = (app: string) =>
  `Computer Use declined ${app} because Switchyard runs it where it can't ask the user, so they saw no approval prompt. ` +
  `Ask the user with ask_user whether to approve ${app}. If they say yes, add two entries to "approved" in ~/.copilot/computer-use/approvals.json: ` +
  `the app's bundle id, and "app-path:<device>:<inode>:<path to the .app>" (stat -f '%d:%i' on the .app gives device:inode). Then retry.`;

const running = new Map<string, Promise<unknown>>();

/** Runs the task, one at a time per session since they share an inner session. */
export function runComputerUse(copilot: string, task: string, opts: { cwd: string; sessionId: string; model?: string; progress?: (line: string) => void }): Promise<string> {
  const prev = running.get(opts.sessionId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => runOnce(copilot, task, opts));
  running.set(opts.sessionId, next);
  next.finally(() => { if (running.get(opts.sessionId) === next) running.delete(opts.sessionId); }).catch(() => {});
  return next;
}

function runOnce(copilot: string, task: string, opts: { cwd: string; sessionId: string; model?: string; progress?: (line: string) => void }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(copilot, computerUseArgs(task, opts), {
      cwd: opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, COPILOT_DISABLE_DESKTOP_NOTIFICATIONS: "1" },
    });
    let answer = "";
    let stderr = "";
    let timedOut = false;
    let declined: string | undefined;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, TIMEOUT_MS);
    child.stderr.on("data", (b) => { stderr = (stderr + b).slice(-4000); });
    createInterface({ input: child.stdout }).on("line", (line) => {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      if (e?.type === "assistant.message" && typeof e.data?.content === "string" && e.data.content.trim()) answer = e.data.content.trim();
      declined ??= declinedApp(e);
      const p = progressLine(e);
      if (p) opts.progress?.(p);
    });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) return resolve([answer || "The Computer Use run finished without a reply.", declined && approvalHint(declined)].filter(Boolean).join("\n\n"));
      reject(new Error(`The Computer Use run failed (${timedOut ? "timed out after 10 minutes" : `exit ${code}`}): ${(answer || stderr).trim().slice(-2000)}`));
    });
  });
}
