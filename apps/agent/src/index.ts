import { createLogger, logThinking, logToolCall, logToolResult } from "@my-agent-platform/logger";
import { type AgentEvent, sendMessageRequestSchema } from "@my-agent-platform/shared-types";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { loadAgentConfig, toSdkQueryOptions } from "./configLoader.js";
import { buildAgentCustomToolsServer } from "./customTools.js";
import { ClaudeSdkClient } from "./sdkClient.js";
import type { AgentSdkClient } from "./sdkClient.js";
import { SESSION_CONFIG_TOOL_ALLOW_ENTRY, buildSessionConfigServer } from "./sessionConfigTool.js";

const logger = createLogger("agent");

export function createApp(agentDir: string, sdkClient: AgentSdkClient = new ClaudeSdkClient()) {
  const config = loadAgentConfig(agentDir);
  const app = new Hono();

  app.get("/healthz", (c) => c.text("ok"));

  app.post("/v1/sessions/:sessionId/messages", async (c) => {
    const sessionId = c.req.param("sessionId");
    const parsed = sendMessageRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }
    const body = parsed.data;

    const customToolsServer = buildAgentCustomToolsServer(config, logger, sessionId);
    const sdkOptions = toSdkQueryOptions(config, agentDir);

    const mcpServers: Record<string, unknown> = { "custom-tools": customToolsServer };
    // Only registered when explicitly allowed, same policy as any other tool.
    if (config.tools.allow.includes(SESSION_CONFIG_TOOL_ALLOW_ENTRY)) {
      mcpServers["session-config"] = buildSessionConfigServer();
    }

    return streamSSE(c, async (stream) => {
      try {
        for await (const event of sdkClient.run({
          text: body.text,
          resume: body.resume,
          model: body.model,
          effort: body.effort,
          mcpServers,
          options: sdkOptions,
        })) {
          logAgentEvent(sessionId, event);
          await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error({ sessionId, error: message }, "agent run failed");
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", message }) });
      }
    });
  });

  return app;
}

function logAgentEvent(sessionId: string, event: AgentEvent): void {
  // tool_use / tool_result / thinking are always logged (never sampled) — see packages/logger.
  if (event.type === "tool_call") logToolCall(logger, sessionId, event.toolName, event.input);
  if (event.type === "tool_result") {
    logToolResult(logger, sessionId, event.toolName, event.output, event.isError);
  }
  if (event.type === "thinking") logThinking(logger, sessionId, event.text);
}

if (import.meta.main) {
  const agentDir = process.env.AGENT_CONFIG_DIR ?? "../../agents/default";
  const port = Number(process.env.AGENT_PORT ?? 8081);
  const app = createApp(agentDir);
  Bun.serve({ port, fetch: app.fetch });
  logger.info({ port, agentDir }, "agent listening");
}
