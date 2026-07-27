import { describe, expect, it } from "bun:test";
import { listAgentNames, loadAgentConfig, toSdkQueryOptions } from "../src/configLoader.js";

const agentsRootDir = new URL("./fixtures/agents", import.meta.url).pathname;
const fixtureDir = new URL("./fixtures/agents/test-agent", import.meta.url).pathname;

describe("listAgentNames", () => {
  it("lists subdirectories that contain an agent.yaml", () => {
    expect(listAgentNames(agentsRootDir)).toEqual([
      "test-agent",
      "test-agent-no-session-config",
      "test-agent-with-oauth",
    ]);
  });
});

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
