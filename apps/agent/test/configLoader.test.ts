import { describe, expect, it } from "bun:test";
import { loadAgentConfig, toSdkQueryOptions } from "../src/configLoader.js";

const fixtureDir = new URL("./fixtures/test-agent", import.meta.url).pathname;

describe("configLoader", () => {
  it("loads and validates agent.yaml", () => {
    const config = loadAgentConfig(fixtureDir);
    expect(config.metadata.name).toBe("test-agent");
    expect(config.tools.allow).toContain("Bash");
  });

  it("maps agent.yaml into SDK query options, with sdk: catch-all not overriding named fields", () => {
    const config = loadAgentConfig(fixtureDir);
    const options = toSdkQueryOptions(config, fixtureDir);

    expect(options.allowedTools).toEqual(config.tools.allow);
    expect(options.permissionMode).toBe("default");
    expect(options.strictMcpConfig).toBe(true);
    expect(options.model).toBe("claude-haiku-4-5-20251001");
    expect(options.maxTurns).toBe(20);
    expect(options.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
  });
});
