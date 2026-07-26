import { z } from "zod";

export const effortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof effortSchema>;

/** Agent used when a thread starts without an explicit `@bot agent-name` directive. */
export const DEFAULT_AGENT_NAME = "default";

/**
 * Name of the always-available in-process tool that lets the agent update this
 * session's model/effort mid-conversation (see apps/agent/src/sessionConfigTool.ts).
 * Lives here so both the agent app (which builds the tool) and the slack-connector
 * (which watches for its tool_result to persist the change) share one source of truth.
 */
export const SESSION_CONFIG_TOOL_NAME = "update_session_config";

export const sessionConfigUpdateSchema = z.object({
  model: z.string().optional(),
  effort: effortSchema.optional(),
});
export type SessionConfigUpdate = z.infer<typeof sessionConfigUpdateSchema>;

export const textDeltaEventSchema = z.object({
  type: z.literal("text_delta"),
  text: z.string(),
});

export const thinkingEventSchema = z.object({
  type: z.literal("thinking"),
  text: z.string(),
});

export const toolCallEventSchema = z.object({
  type: z.literal("tool_call"),
  toolName: z.string(),
  input: z.unknown(),
});

export const toolResultEventSchema = z.object({
  type: z.literal("tool_result"),
  toolName: z.string(),
  output: z.unknown(),
  isError: z.boolean().default(false),
});

export const doneEventSchema = z.object({
  type: z.literal("done"),
  finalText: z.string(),
  sessionId: z.string(),
});

export const errorEventSchema = z.object({
  type: z.literal("error"),
  message: z.string(),
});

export const agentEventSchema = z.discriminatedUnion("type", [
  textDeltaEventSchema,
  thinkingEventSchema,
  toolCallEventSchema,
  toolResultEventSchema,
  doneEventSchema,
  errorEventSchema,
]);

export type AgentEvent = z.infer<typeof agentEventSchema>;

export const sendMessageRequestSchema = z.object({
  text: z.string(),
  /** Agent SDK's own session id from a prior `done` event, to continue that conversation. */
  resume: z.string().optional(),
  model: z.string().optional(),
  effort: effortSchema.optional(),
});

export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;
