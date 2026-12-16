import { join } from "node:path";
import type * as Sdk from "copilot-sdk";
import { ROOT } from "./paths.ts";

// bin/switchyard links vendor/copilot-sdk to the SDK bundled with the newest installed CLI.
export const sdk: typeof Sdk = await import(join(ROOT, "vendor/copilot-sdk/index.js"));
export type { CopilotClient, CopilotSession, SessionEvent } from "copilot-sdk";

/** A tool's error as a failed result, which is the only way its message reaches the model. */
export function toolFailure(e: unknown): Sdk.ToolResultObject {
  const message = e instanceof Error ? e.message : String(e);
  return { textResultForLlm: message || "The tool failed", resultType: "failure" };
}

/**
 * sdk.defineTool, with the handler's errors returned to the model. The runtime shows the model only
 * "Tool execution failed" for a handler that throws, so it can't tell what to fix.
 */
export function defineTool<T>(name: string, config: Parameters<typeof Sdk.defineTool<T>>[1]): Sdk.Tool<T> {
  const handler = config.handler;
  if (!handler) return sdk.defineTool<T>(name, config);
  return sdk.defineTool<T>(name, {
    ...config,
    handler: async (args, invocation) => {
      try {
        return await handler(args, invocation);
      } catch (e) {
        return toolFailure(e);
      }
    },
  });
}
