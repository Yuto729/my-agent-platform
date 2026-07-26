import { z } from "zod";

const jsonSchemaPropertySchema: z.ZodType<Record<string, unknown>> = z.record(
  z.string(),
  z.unknown(),
);

export const functionParametersSchema = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), jsonSchemaPropertySchema).default({}),
  required: z.array(z.string()).default([]),
});

export const functionDefSchema = z.object({
  name: z.string(),
  description: z.string(),
  command: z.string(),
  parameters: functionParametersSchema,
});

export const functionsFileSchema = z.object({
  functions: z.array(functionDefSchema).default([]),
});

export type FunctionDef = z.infer<typeof functionDefSchema>;
export type FunctionsFile = z.infer<typeof functionsFileSchema>;
