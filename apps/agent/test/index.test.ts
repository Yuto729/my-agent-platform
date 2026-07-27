import { describe, expect, it } from "bun:test";
import type { AgentEvent } from "@my-agent-platform/shared-types";
import { FakeSdkClient } from "../src/fakeSdkClient.js";
import { createApp } from "../src/index.js";
import type { AgentSdkClient, RunParams } from "../src/sdkClient.js";

class SlowSdkClient implements AgentSdkClient {
  constructor(private readonly delayMs: number) {}

  async *run(_params: RunParams): AsyncGenerator<AgentEvent> {
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    yield { type: "done", finalText: "ok", sessionId: "s1" };
  }
}

const agentsRootDir = new URL("./fixtures/agents", import.meta.url).pathname;

describe("agent app", () => {
  it("GET /healthz returns ok", async () => {
    const app = createApp(agentsRootDir, new FakeSdkClient([]));
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
  });

  it("GET /v1/agents lists the known agent names", async () => {
    const app = createApp(agentsRootDir, new FakeSdkClient([]));
    const res = await app.request("/v1/agents");
    const body = (await res.json()) as { agents: string[] };
    expect(body.agents).toEqual([
      "test-agent",
      "test-agent-no-session-config",
      "test-agent-with-oauth",
    ]);
  });

  it("streams SSE events from the SDK client for a message", async () => {
    const fake = new FakeSdkClient([
      { type: "text_delta", text: "Hello" },
      { type: "tool_call", toolName: "get_current_time", input: {} },
      { type: "tool_result", toolName: "get_current_time", output: "12:00", isError: false },
      { type: "done", finalText: "Hello", sessionId: "sdk-session-1" },
    ]);
    const app = createApp(agentsRootDir, fake);

    const res = await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("event: text_delta");
    expect(body).toContain("event: tool_call");
    expect(body).toContain("event: tool_result");
    expect(body).toContain("event: done");
    expect(body).toContain("sdk-session-1");

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.text).toBe("hi");
  });

  it("404s for an unknown agent name", async () => {
    const app = createApp(agentsRootDir, new FakeSdkClient([]));
    const res = await app.request("/v1/agents/does-not-exist/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(res.status).toBe(404);
  });

  it("registers the session-config tool only when agent.yaml allows it", async () => {
    const allowed = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(agentsRootDir, allowed);
    await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(Object.keys(allowed.calls[0]?.mcpServers ?? {})).toContain("session-config");

    const disallowed = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    await app.request("/v1/agents/test-agent-no-session-config/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    const appNoConfig = createApp(agentsRootDir, disallowed);
    await appNoConfig.request("/v1/agents/test-agent-no-session-config/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(Object.keys(disallowed.calls[0]?.mcpServers ?? {})).not.toContain("session-config");
  });

  it("registers static HTTP MCP servers declared in .mcp.json", async () => {
    const previousToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "test-pat";
    try {
      const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
      const app = createApp(agentsRootDir, fake);
      await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hi" }),
      });
      const mcpServers = fake.calls[0]?.mcpServers as Record<
        string,
        { headers: { Authorization: string } }
      >;
      expect(mcpServers.github).toBeDefined();
      expect(mcpServers.github.headers.Authorization).toBe("Bearer test-pat");
    } finally {
      if (previousToken === undefined) process.env.GITHUB_TOKEN = undefined;
      else process.env.GITHUB_TOKEN = previousToken;
    }
  });

  it("registers the oauth tool only when agent.yaml allows it, and only when PUBLIC_APP_BASE_URL is set", async () => {
    const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(agentsRootDir, fake);
    await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    // test-agent's fixture agent.yaml does not allow mcp__oauth__initiate_oauth.
    expect(Object.keys(fake.calls[0]?.mcpServers ?? {})).not.toContain("oauth");
  });

  it("registers a provider's MCP server only when a live token has been saved for it", async () => {
    const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(agentsRootDir, fake);
    await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    // No token has been saved for "readwise" in the (in-memory, GOOGLE_CLOUD_PROJECT-unset)
    // token store used by this test process, so its MCP server must not be registered.
    expect(Object.keys(fake.calls[0]?.mcpServers ?? {})).not.toContain("readwise");
  });

  it("registers the oauth tool when both agent.yaml allows it and PUBLIC_APP_BASE_URL is set", async () => {
    const previousUrl = process.env.PUBLIC_APP_BASE_URL;
    process.env.PUBLIC_APP_BASE_URL = "https://slack-connector.example.run.app";
    try {
      const fake = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
      const app = createApp(agentsRootDir, fake);
      await app.request("/v1/agents/test-agent-with-oauth/sessions/C1:1.1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hi" }),
      });
      expect(Object.keys(fake.calls[0]?.mcpServers ?? {})).toContain("oauth");
    } finally {
      if (previousUrl === undefined) process.env.PUBLIC_APP_BASE_URL = undefined;
      else process.env.PUBLIC_APP_BASE_URL = previousUrl;
    }
  });

  it("sends SSE heartbeats while waiting on a slow tool call, without breaking the final event", async () => {
    const app = createApp(agentsRootDir, new SlowSdkClient(120), 30);

    const res = await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });

    const body = await res.text();
    expect(body).toContain("event: heartbeat");
    expect(body).toContain("event: done");
  });

  it("rejects a request with no text field", async () => {
    const app = createApp(agentsRootDir, new FakeSdkClient([]));
    const res = await app.request("/v1/agents/test-agent/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});
