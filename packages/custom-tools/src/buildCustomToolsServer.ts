import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { FunctionDef } from "@my-agent-platform/shared-types";
import { runFunctionCommand } from "./execCommand.js";
import { functionDefToZodShape } from "./jsonSchemaToZod.js";

export const CUSTOM_TOOLS_SERVER_NAME = "custom-tools";

export interface ToolHooks {
  onCall?(toolName: string, input: unknown): void;
  onResult?(toolName: string, output: unknown, isError: boolean): void;
}

/** `agent.yaml`'s `tools.allow` entries are `mcp__custom-tools__<name>`; extract the bare names. */
export function filterFunctionDefsByAllowlist(
  defs: FunctionDef[],
  allowedToolNames: string[],
): FunctionDef[] {
  const prefix = `mcp__${CUSTOM_TOOLS_SERVER_NAME}__`;
  const allowedNames = new Set(
    allowedToolNames.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length)),
  );
  return defs.filter((d) => allowedNames.has(d.name));
}

export function buildCustomToolsServer(defs: FunctionDef[], hooks: ToolHooks = {}) {
  const tools = defs.map((def) =>
    tool(
      def.name,
      def.description,
      functionDefToZodShape(def),
      async (args: Record<string, unknown>) => {
        hooks.onCall?.(def.name, args);
        try {
          const output = await runFunctionCommand(def.command, args);
          hooks.onResult?.(def.name, output, false);
          return { content: [{ type: "text" as const, text: output }] };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          hooks.onResult?.(def.name, message, true);
          return { content: [{ type: "text" as const, text: `error: ${message}` }], isError: true };
        }
      },
    ),
  );

  return createSdkMcpServer({ name: CUSTOM_TOOLS_SERVER_NAME, tools });
}
