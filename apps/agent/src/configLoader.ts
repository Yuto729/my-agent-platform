import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentConfig } from "@my-agent-platform/shared-types";
import { agentConfigSchema } from "@my-agent-platform/shared-types";
import { parse as parseYaml } from "yaml";

/** Names of `agents/<name>/` subdirectories that contain an `agent.yaml`. */
export function listAgentNames(agentsRootDir: string): string[] {
  return readdirSync(agentsRootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(resolve(agentsRootDir, name, "agent.yaml")))
    .sort();
}

export function loadAgentConfig(agentDir: string): AgentConfig {
  const path = resolve(agentDir, "agent.yaml");
  const raw = readFileSync(path, "utf-8");
  return agentConfigSchema.parse(parseYaml(raw));
}

export interface SdkQueryOptions {
  cwd: string;
  model?: string;
  systemPrompt: { type: "preset"; preset: "claude_code"; append?: string } | string;
  tools?: { type: "preset"; preset: "claude_code" };
  allowedTools: string[];
  disallowedTools: string[];
  permissionMode: "default" | "plan" | "dontAsk" | "bypassPermissions";
  allowDangerouslySkipPermissions: boolean;
  strictMcpConfig: boolean;
  skills?: string[] | "all";
  env: Record<string, string>;
  includePartialMessages: true;
  [extraSdkOption: string]: unknown;
}

/** Maps the structured `agent.yaml` sections into Agent SDK `query()` options.
 *  The `sdk:` catch-all section is spread in last so future SDK options work
 *  without schema changes, but never overrides the named sections above it. */
export function toSdkQueryOptions(config: AgentConfig, agentDir: string): SdkQueryOptions {
  const named: SdkQueryOptions = {
    cwd: agentDir,
    systemPrompt: config.systemPrompt.custom ?? {
      type: "preset",
      preset: "claude_code",
      ...(config.systemPrompt.append ? { append: config.systemPrompt.append } : {}),
    },
    tools:
      config.tools.preset === "claude_code" ? { type: "preset", preset: "claude_code" } : undefined,
    allowedTools: config.tools.allow,
    disallowedTools: config.tools.deny,
    permissionMode: config.permissions.mode,
    allowDangerouslySkipPermissions: config.permissions.allowDangerouslySkipPermissions,
    strictMcpConfig: config.mcp.strict,
    skills: config.skills === false ? undefined : config.skills,
    // The SDK's `env` option *replaces* process.env for the spawned subprocess rather than
    // merging into it, so pass the parent env through explicitly or CLAUDE_CODE_OAUTH_TOKEN,
    // PATH, etc. all disappear for the CLI subprocess.
    env: { ...(process.env as Record<string, string>), ...config.env },
    includePartialMessages: true,
  };

  return { ...config.sdk, ...named };
}
