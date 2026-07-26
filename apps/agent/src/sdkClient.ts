import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@my-agent-platform/shared-types";
import type { SdkQueryOptions } from "./configLoader.js";

export interface RunParams {
  text: string;
  resume?: string;
  model?: string;
  effort?: string;
  mcpServers?: Record<string, unknown>;
  options: SdkQueryOptions;
}

export interface AgentSdkClient {
  run(params: RunParams): AsyncGenerator<AgentEvent>;
}

function textOf(block: Record<string, unknown>): string | undefined {
  return typeof block.text === "string" ? block.text : undefined;
}

export class ClaudeSdkClient implements AgentSdkClient {
  async *run(params: RunParams): AsyncGenerator<AgentEvent> {
    const q = query({
      prompt: params.text,
      options: {
        ...params.options,
        resume: params.resume,
        model: params.model,
        effort: params.effort,
        mcpServers: params.mcpServers,
      } as never,
    });

    let finalText = "";
    let sessionId = "";
    const toolNameByUseId = new Map<string, string>();

    for await (const message of q) {
      const msg = message as Record<string, unknown>;
      if (typeof msg.session_id === "string") {
        sessionId = msg.session_id;
      }

      switch (msg.type) {
        case "stream_event": {
          const event = msg.event as Record<string, unknown> | undefined;
          if (event?.type === "content_block_delta") {
            const delta = event.delta as Record<string, unknown> | undefined;
            if (delta?.type === "text_delta" && typeof delta.text === "string") {
              finalText += delta.text;
              yield { type: "text_delta", text: delta.text };
            } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
              yield { type: "thinking", text: delta.thinking };
            }
          }
          break;
        }
        case "assistant": {
          const content = (msg.message as { content?: unknown[] } | undefined)?.content ?? [];
          for (const block of content as Record<string, unknown>[]) {
            if (block.type === "tool_use") {
              const toolName = String(block.name ?? "unknown");
              if (typeof block.id === "string") toolNameByUseId.set(block.id, toolName);
              yield { type: "tool_call", toolName, input: block.input };
            }
          }
          break;
        }
        case "user": {
          const content = (msg.message as { content?: unknown[] } | undefined)?.content ?? [];
          for (const block of content as Record<string, unknown>[]) {
            if (block.type === "tool_result") {
              const useId = String(block.tool_use_id ?? "");
              yield {
                type: "tool_result",
                toolName: toolNameByUseId.get(useId) ?? useId ?? "unknown",
                output: block.content ?? textOf(block),
                isError: Boolean(block.is_error),
              };
            }
          }
          break;
        }
        case "result": {
          if (typeof msg.result === "string") {
            finalText = msg.result;
          }
          break;
        }
        default:
          break;
      }
    }

    yield { type: "done", finalText, sessionId };
  }
}
