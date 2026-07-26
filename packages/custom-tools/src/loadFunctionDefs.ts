import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { FunctionDef } from "@my-agent-platform/shared-types";
import { functionsFileSchema } from "@my-agent-platform/shared-types";
import { parse as parseYaml } from "yaml";

/** Loads functions.yaml and resolves each `command` path relative to the yaml file's directory. */
export function loadFunctionDefs(functionsYamlPath: string): FunctionDef[] {
  const raw = readFileSync(functionsYamlPath, "utf-8");
  const parsed = functionsFileSchema.parse(parseYaml(raw));
  const baseDir = dirname(functionsYamlPath);

  return parsed.functions.map((def) => ({
    ...def,
    command: isAbsolute(def.command) ? def.command : resolve(baseDir, def.command),
  }));
}
