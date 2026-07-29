import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CLONE_ROOT,
  listAgentNames,
  loadAgentConfig,
  toSdkQueryOptions,
} from "../src/configLoader.js";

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

  it("grants read access to CLONE_ROOT without requiring an interactive permission prompt", () => {
    const config = loadAgentConfig(fixtureDir);
    const previousCloneRoot = process.env.CLONE_ROOT;
    process.env.CLONE_ROOT = undefined;
    try {
      expect(toSdkQueryOptions(config, fixtureDir).additionalDirectories).toEqual([
        DEFAULT_CLONE_ROOT,
      ]);
    } finally {
      if (previousCloneRoot !== undefined) process.env.CLONE_ROOT = previousCloneRoot;
    }
  });

  it("honors a custom CLONE_ROOT env var", () => {
    const config = loadAgentConfig(fixtureDir);
    const previousCloneRoot = process.env.CLONE_ROOT;
    const customRoot = join(mkdtempSync(join(tmpdir(), "clone-root-")), "nested");
    process.env.CLONE_ROOT = customRoot;
    try {
      expect(toSdkQueryOptions(config, fixtureDir).additionalDirectories).toEqual([customRoot]);
    } finally {
      if (previousCloneRoot === undefined) process.env.CLONE_ROOT = undefined;
      else process.env.CLONE_ROOT = previousCloneRoot;
      rmSync(customRoot, { recursive: true, force: true });
    }
  });

  it("creates CLONE_ROOT if it doesn't exist yet, since additionalDirectories only takes effect for a path that already exists at session start", () => {
    const config = loadAgentConfig(fixtureDir);
    const previousCloneRoot = process.env.CLONE_ROOT;
    const parent = mkdtempSync(join(tmpdir(), "clone-root-"));
    const notYetCreated = join(parent, "does", "not", "exist", "yet");
    process.env.CLONE_ROOT = notYetCreated;
    try {
      expect(existsSync(notYetCreated)).toBe(false);
      toSdkQueryOptions(config, fixtureDir);
      expect(existsSync(notYetCreated)).toBe(true);
    } finally {
      if (previousCloneRoot === undefined) process.env.CLONE_ROOT = undefined;
      else process.env.CLONE_ROOT = previousCloneRoot;
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("sets up transparent git credentials when GITHUB_TOKEN is configured", () => {
    const config = loadAgentConfig(fixtureDir);
    const previousToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "test-pat";
    try {
      const { env } = toSdkQueryOptions(config, fixtureDir);
      expect(env.GIT_ASKPASS).toContain("git-askpass.sh");
      expect(env.GIT_CONFIG_GLOBAL).toContain("gitconfig");
      expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    } finally {
      if (previousToken === undefined) process.env.GITHUB_TOKEN = undefined;
      else process.env.GITHUB_TOKEN = previousToken;
    }
  });

  it("does not set up git credentials when GITHUB_TOKEN is unset", () => {
    const config = loadAgentConfig(fixtureDir);
    const previousToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = undefined;
    try {
      const { env } = toSdkQueryOptions(config, fixtureDir);
      expect(env.GIT_ASKPASS).toBeUndefined();
      expect(env.GIT_CONFIG_GLOBAL).toBeUndefined();
    } finally {
      if (previousToken !== undefined) process.env.GITHUB_TOKEN = previousToken;
    }
  });
});
