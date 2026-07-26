import type { FunctionDef } from "@my-agent-platform/shared-types";
import { z } from "zod";

function propertyToZod(prop: Record<string, unknown>): z.ZodTypeAny {
  const description = typeof prop.description === "string" ? prop.description : undefined;

  let schema: z.ZodTypeAny;
  switch (prop.type) {
    case "string":
      schema = z.string();
      break;
    case "number":
      schema = z.number();
      break;
    case "boolean":
      schema = z.boolean();
      break;
    default:
      schema = z.unknown();
  }

  return description ? schema.describe(description) : schema;
}

/** Converts a function's JSON-Schema-like `parameters` into a Zod shape for the SDK's `tool()`. */
export function functionDefToZodShape(def: FunctionDef): z.ZodRawShape {
  const entries = Object.entries(def.parameters.properties).map(([key, prop]) => {
    const zodType = propertyToZod(prop as Record<string, unknown>);
    return [key, def.parameters.required.includes(key) ? zodType : zodType.optional()] as const;
  });
  return Object.fromEntries(entries);
}
