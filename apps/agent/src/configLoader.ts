import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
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
  /** Directories outside `cwd` that read-only tools (Read/Grep/Glob) may access without an
   *  interactive permission prompt — needed because the model `git clone`s repos outside the
   *  agent's cwd (see GIT_ASKPASS below), and there's no human available to approve a
   *  permission request in this runtime. */
  additionalDirectories: string[];
  [extraSdkOption: string]: unknown;
}

/** Where the model is instructed (via agent.yaml's systemPrompt) to `git clone` into, so
 *  cloned repos land somewhere already covered by `additionalDirectories` above. */
export const DEFAULT_CLONE_ROOT = "/tmp/repos";

const GIT_ASKPASS_SCRIPT = resolve(import.meta.dirname, "..", "bin", "git-askpass.sh");
const GIT_CONFIG_GLOBAL = resolve(import.meta.dirname, "..", "bin", "gitconfig");

/**
 * When a GitHub PAT is configured, lets the model run plain `git clone`/`git fetch` HTTPS
 * commands itself via the Bash tool, authenticating transparently: GIT_ASKPASS supplies the
 * token as the password prompt's answer, and the checked-in gitconfig supplies the username
 * (`x-access-token`), so the token never needs to appear in a command the model writes or in
 * tool_use/tool_result logs (see docs/architecture.md).
 */
function gitCredentialEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  if (!env.GITHUB_TOKEN) return {};
  return {
    GIT_ASKPASS: GIT_ASKPASS_SCRIPT,
    GIT_CONFIG_GLOBAL,
    GIT_TERMINAL_PROMPT: "0",
  };
}

/** Maps the structured `agent.yaml` sections into Agent SDK `query()` options.
 *  The `sdk:` catch-all section is spread in last so future SDK options work
 *  without schema changes, but never overrides the named sections above it. */
export function toSdkQueryOptions(config: AgentConfig, agentDir: string): SdkQueryOptions {
  const cloneRoot = process.env.CLONE_ROOT ?? DEFAULT_CLONE_ROOT;
  // additionalDirectories only takes effect for a path that already exists when the SDK
  // registers it at query start — creating it *during* the session (e.g. via `git clone`)
  // is too late and the read-permission prompt still fires. So it must exist upfront.
  mkdirSync(cloneRoot, { recursive: true });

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
    env: {
      ...(process.env as Record<string, string>),
      ...gitCredentialEnv(process.env),
      ...config.env,
    },
    includePartialMessages: true,
    additionalDirectories: [cloneRoot],
  };

  return { ...config.sdk, ...named };
}
