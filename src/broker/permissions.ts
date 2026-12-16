// Tool permission requests: which ones wait for the user, what their card shows, and how an answer
// becomes the runtime's decision. Mirrors the choices the terminal CLI offers for each kind.
import type { PermissionRequestResult } from "copilot-sdk";

export type AgentMode = "interactive" | "plan" | "autopilot";
export type PermissionChoice = "once" | "session" | "deny";

/** What a permission card shows. */
export interface PermissionView {
  kind: string;
  title: string;
  intention?: string;
  command?: string;
  paths?: string[];
  url?: string;
  tool?: string;
  args?: string;
  diff?: string;
  warning?: string;
  /** Label for "Allow for this session", present only when the request can be approved that way. */
  sessionLabel?: string;
}

type Req = Record<string, any>;

/**
 * Autopilot approves tool use as it always has. Interactive and Plan ask, as the CLI does, and so
 * does an unknown mode. Managed policy can require a person whatever the mode.
 */
export function asksFirst(mode: AgentMode | undefined, request: Req, invocation: { managedSettingsEnabled?: boolean; promptRequest?: Req } = {}): boolean {
  const managed = invocation.promptRequest?.managedApprovalRequired ?? request.managedApprovalRequired;
  return mode !== "autopilot" || !!managed || !!invocation.managedSettingsEnabled;
}

const json = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v, null, 2));

/** The session-scoped approval the runtime accepts for this request, if it offers one. */
function sessionApproval(p: Req): { label: string; result: PermissionRequestResult } | undefined {
  const session = (label: string, extra: Req = {}) => ({ label, result: { kind: "approve-for-session", ...extra } as PermissionRequestResult });
  switch (p.kind) {
    case "commands":
    case "shell": {
      const ids: string[] = p.commandIdentifiers ?? p.commands?.map((c: Req) => c.identifier) ?? [];
      return p.canOfferSessionApproval && ids.length ? session(`Allow ${ids.join(", ")} for this session`, { approval: { kind: "commands", commandIdentifiers: ids } }) : undefined;
    }
    case "write": return p.canOfferSessionApproval ? session("Allow file edits for this session", { approval: { kind: "write" } }) : undefined;
    case "read": return session("Allow reads for this session", { approval: { kind: "read" } });
    case "path": return session(`Allow ${p.paths?.length === 1 ? "this path" : "these paths"} for this session`);
    case "url": return p.parentDomainPattern ? session(`Allow ${p.parentDomainPattern} for this session`, { domain: p.parentDomainPattern }) : undefined;
    case "mcp": return session(`Allow ${p.toolName} for this session`, { approval: { kind: "mcp", serverName: p.serverName, toolName: p.toolName } });
    case "memory": return session("Allow memory updates for this session", { approval: { kind: "memory" } });
    case "custom-tool": return session(`Allow ${p.toolName} for this session`, { approval: { kind: "custom-tool", toolName: p.toolName } });
    case "extension-management": return session(`Allow extension ${p.operation} for this session`, { approval: { kind: "extension-management", operation: p.operation } });
    case "workflow": return p.approvalKey ? session("Allow this workflow for this session", { approval: { kind: "workflow", approvalKey: p.approvalKey } }) : undefined;
    case "extension-permission-access": return session(`Allow ${p.extensionName} for this session`, { approval: { kind: "extension-permission-access", extensionName: p.extensionName } });
    case "extension-env-access": return session(`Allow these variables for ${p.extensionName} this session`, { approval: { kind: "extension-env-access", extensionName: p.extensionName, environmentVariables: p.environmentVariables } });
  }
}

/** The request as the user should see it. The runtime's prompt for it, when it sends one, says what needs approving. */
export function describePermission(request: Req, prompt?: Req): PermissionView {
  const p = { ...request, ...prompt };
  const bypass = request.requestSandboxBypass ? `Runs outside the sandbox${request.requestSandboxBypassReason ? `: ${request.requestSandboxBypassReason}` : ""}` : undefined;
  const warning = [p.warning, bypass].filter(Boolean).join("\n") || undefined;
  const base = { kind: p.kind, intention: p.intention, warning, sessionLabel: sessionApproval(p)?.label };
  switch (p.kind) {
    case "commands":
    case "shell": return { ...base, title: "Run a shell command", command: p.fullCommandText };
    case "write": return { ...base, title: "Edit a file", paths: [p.fileName], diff: p.diff || undefined };
    case "read": return { ...base, title: "Read a file", paths: [p.path] };
    case "path": return { ...base, title: p.accessKind === "write" ? "Write outside the allowed folders" : p.accessKind === "shell" ? "Run a command on paths outside the allowed folders" : "Read outside the allowed folders", paths: p.paths, command: p.fullCommandText };
    case "url": return { ...base, title: "Fetch a URL", url: p.url, ...(p.redirectedFrom ? { intention: [p.intention, `Redirected from ${p.redirectedFrom}`].filter(Boolean).join("\n") } : {}) };
    case "mcp": return { ...base, title: `Use ${p.toolTitle || p.toolName} from ${p.serverDisplayName || p.serverName}`, tool: `${p.serverName}/${p.toolName}`, args: json(p.args) };
    case "memory": return { ...base, title: p.action === "vote" ? "Vote on a memory" : "Store a memory", intention: [p.fact, p.reason].filter(Boolean).join("\n") };
    case "custom-tool": return { ...base, title: `Use ${p.toolName}`, tool: p.toolName, intention: p.toolDescription, args: json(p.args) };
    case "hook": return { ...base, title: `Allow ${p.toolName}`, tool: p.toolName, intention: p.hookMessage, args: json(p.toolArgs) };
    case "workflow": return { ...base, title: `${p.operation === "author" ? "Author" : "Run"} workflow ${p.name}`, intention: p.description };
    case "extension-management": return { ...base, title: `${p.operation} extension${p.extensionName ? ` ${p.extensionName}` : ""}` };
    case "extension-permission-access": return { ...base, title: `Give ${p.extensionName} more access`, intention: p.capabilities?.join(", ") };
    case "extension-env-access": return { ...base, title: `Let ${p.extensionName} read environment variables`, intention: p.environmentVariables?.join(", ") };
    default: return { ...base, title: `Allow ${p.kind ?? "a tool"}`, args: json(p) };
  }
}

/** One line naming the request, for notifications. */
export function permissionSummary(v: PermissionView): string {
  const what = v.command ?? v.url ?? v.paths?.join(", ") ?? v.tool;
  return what ? `${v.title}: ${what.split("\n")[0]}` : v.title;
}

/**
 * The runtime's decision for the user's answer. Hook prompts take the older result kinds, as in the CLI.
 * A denial without feedback stops the turn; with feedback the agent reads it and carries on.
 */
export function permissionResult(choice: PermissionChoice, request: Req, prompt?: Req, feedback?: string): PermissionRequestResult {
  const p = { ...request, ...prompt };
  const hook = p.kind === "hook";
  if (choice === "deny") return { kind: hook ? "denied-interactively-by-user" : "reject", ...(feedback?.trim() ? { feedback: feedback.trim() } : {}) };
  if (choice === "session" && !hook) {
    const s = sessionApproval(p);
    if (s) return s.result;
  }
  return hook ? { kind: "approved" } : { kind: "approve-once", approvedInteractively: true };
}
