import { z } from "zod";

const systemPromptSchema = z
  .object({
    preset: z.literal("claude_code").optional(),
    append: z.string().optional(),
    custom: z.string().optional(),
  })
  .refine((v) => v.preset !== undefined || v.custom !== undefined, {
    message: "systemPrompt requires either `preset` or `custom`",
  });

const toolsSchema = z.object({
  preset: z.enum(["claude_code", "none"]).default("claude_code"),
  allow: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
  aliases: z.record(z.string(), z.string()).default({}),
});

const permissionsSchema = z.object({
  mode: z.enum(["default", "plan", "dontAsk", "bypassPermissions"]).default("default"),
  allowDangerouslySkipPermissions: z.boolean().default(false),
});

const skillsSchema = z.union([z.literal("all"), z.literal(false), z.array(z.string())]).default([]);

const mcpSchema = z.object({
  strict: z.boolean().default(true),
});

const sdkSchema = z.record(z.string(), z.unknown()).default({});

export const agentConfigSchema = z.object({
  apiVersion: z.literal("v1"),
  kind: z.literal("Agent"),
  metadata: z.object({
    name: z.string(),
    description: z.string().optional(),
  }),
  systemPrompt: systemPromptSchema,
  // Fully-resolved literals here: zod v4's `.default()` substitutes the value as-is
  // rather than re-running it through the wrapped schema's own field defaults.
  tools: toolsSchema.default({ preset: "claude_code", allow: [], deny: [], aliases: {} }),
  permissions: permissionsSchema.default({
    mode: "default",
    allowDangerouslySkipPermissions: false,
  }),
  skills: skillsSchema,
  mcp: mcpSchema.default({ strict: true }),
  env: z.record(z.string(), z.string()).default({}),
  sdk: sdkSchema,
});

export type AgentConfig = z.infer<typeof agentConfigSchema>;
