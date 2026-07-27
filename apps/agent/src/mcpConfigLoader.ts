import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const httpMcpServerSchema = z.object({
  type: z.literal("http"),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).default({}),
});

const mcpConfigFileSchema = z.object({
  mcpServers: z.record(z.string(), httpMcpServerSchema).default({}),
});

export interface ResolvedHttpMcpServer {
  type: "http";
  url: string;
  headers: Record<string, string>;
}

function substituteEnvPlaceholders(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, varName: string) => {
    const resolved = env[varName];
    if (!resolved) throw new Error(`missing required env var: ${varName}`);
    return resolved;
  });
}

/**
 * Loads `<agentDir>/.mcp.json` (static, header-based MCP servers such as GitHub's remote
 * server with a PAT). OAuth-backed servers (e.g. Readwise) are NOT declared here — their
 * headers change at runtime, so they're built programmatically in index.ts instead (see
 * packages/oauth-store).
 */
export function loadMcpConfig(
  agentDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, ResolvedHttpMcpServer> {
  const path = resolve(agentDir, ".mcp.json");
  if (!existsSync(path)) return {};

  const parsed = mcpConfigFileSchema.parse(JSON.parse(readFileSync(path, "utf-8")));
  const resolved: Record<string, ResolvedHttpMcpServer> = {};
  for (const [name, server] of Object.entries(parsed.mcpServers)) {
    try {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(server.headers)) {
        headers[key] = substituteEnvPlaceholders(value, env);
      }
      resolved[name] = { type: "http", url: server.url, headers };
    } catch {
      // A referenced env var (e.g. GITHUB_TOKEN) isn't configured in this environment.
      // Skip just this server rather than failing every request to this agent.
    }
  }
  return resolved;
}
