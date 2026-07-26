import { z } from "zod";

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
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
});

export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;
