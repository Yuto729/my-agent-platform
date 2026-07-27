import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMcpConfig } from "../src/mcpConfigLoader.js";

describe("loadMcpConfig", () => {
  it("returns an empty object when .mcp.json does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    try {
      expect(loadMcpConfig(dir)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("substitutes ${ENV_VAR} placeholders in header values", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          github: {
            type: "http",
            url: "https://api.githubcopilot.com/mcp/",
            headers: { Authorization: "Bearer ${TEST_GITHUB_TOKEN}" },
          },
        },
      }),
    );
    try {
      const config = loadMcpConfig(dir, { TEST_GITHUB_TOKEN: "pat-123" } as NodeJS.ProcessEnv);
      expect(config.github).toEqual({
        type: "http",
        url: "https://api.githubcopilot.com/mcp/",
        headers: { Authorization: "Bearer pat-123" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips a server whose referenced env var is missing, rather than throwing", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-config-"));
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          github: {
            type: "http",
            url: "https://api.githubcopilot.com/mcp/",
            headers: { Authorization: "Bearer ${MISSING_VAR}" },
          },
        },
      }),
    );
    try {
      expect(loadMcpConfig(dir, {} as NodeJS.ProcessEnv)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
