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
    expect(body.agents).toEqual(["test-agent", "test-agent-no-session-config"]);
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
