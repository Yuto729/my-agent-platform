import { describe, expect, it } from "bun:test";
import { agentConfigSchema } from "../src/agentConfig.js";

describe("agentConfigSchema", () => {
  it("parses a minimal valid config with defaults filled in", () => {
    const parsed = agentConfigSchema.parse({
      apiVersion: "v1",
      kind: "Agent",
      metadata: { name: "default" },
      systemPrompt: { preset: "claude_code" },
      skills: false,
      sdk: {},
    });

    expect(parsed.tools.preset).toBe("claude_code");
    expect(parsed.permissions.mode).toBe("default");
    expect(parsed.mcp.strict).toBe(true);
    expect(parsed.skills).toBe(false);
  });

  it("rejects a systemPrompt with neither preset nor custom", () => {
    expect(() =>
      agentConfigSchema.parse({
        apiVersion: "v1",
        kind: "Agent",
        metadata: { name: "default" },
        systemPrompt: {},
        skills: [],
        sdk: {},
      }),
    ).toThrow();
  });
});
