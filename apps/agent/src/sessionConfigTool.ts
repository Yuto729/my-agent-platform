import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { SESSION_CONFIG_TOOL_NAME, effortSchema } from "@my-agent-platform/shared-types";
import { z } from "zod";

export const SESSION_CONFIG_SERVER_NAME = "session-config";
export const SESSION_CONFIG_TOOL_ALLOW_ENTRY = `mcp__${SESSION_CONFIG_SERVER_NAME}__${SESSION_CONFIG_TOOL_NAME}`;

/**
 * A single always-defined tool that lets the model change this session's
 * model/effort mid-conversation. It doesn't touch session-store directly (the
 * agent app stays platform-agnostic) — it just echoes the requested change back
 * as its tool_result; the caller (slack-connector's worker) watches for that
 * specific tool's result and persists it. See packages/shared-types/sseEvents.ts.
 */
export function buildSessionConfigServer() {
  const updateTool = tool(
    SESSION_CONFIG_TOOL_NAME,
    "ユーザーが会話中に使用モデルや思考の深さ(effort)の変更を依頼したときに呼ぶ。反映は次の発言から。",
    {
      model: z
        .string()
        .optional()
        .describe("切り替え先のモデル名(例: claude-sonnet-5, claude-haiku-4-5-20251001)"),
      effort: effortSchema.optional().describe("思考の深さ"),
    },
    async (args: { model?: string; effort?: z.infer<typeof effortSchema> }) => {
      if (!args.model && !args.effort) {
        return {
          content: [
            { type: "text" as const, text: "modelまたはeffortのいずれかを指定してください" },
          ],
          isError: true,
        };
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(args) }] };
    },
  );

  return createSdkMcpServer({ name: SESSION_CONFIG_SERVER_NAME, tools: [updateTool] });
}
