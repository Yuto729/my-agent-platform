import { describe, expect, it } from "bun:test";
import { FakeSdkClient } from "../src/fakeSdkClient.js";
import { createApp } from "../src/index.js";

const fixtureDir = new URL("./fixtures/test-agent", import.meta.url).pathname;
const fixtureDirNoSessionConfig = new URL(
  "./fixtures/test-agent-no-session-config",
  import.meta.url,
).pathname;

describe("agent app", () => {
  it("GET /healthz returns ok", async () => {
    const app = createApp(fixtureDir, new FakeSdkClient([]));
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
  });

  it("streams SSE events from the SDK client for a message", async () => {
    const fake = new FakeSdkClient([
      { type: "text_delta", text: "Hello" },
      { type: "tool_call", toolName: "get_current_time", input: {} },
      { type: "tool_result", toolName: "get_current_time", output: "12:00", isError: false },
      { type: "done", finalText: "Hello", sessionId: "sdk-session-1" },
    ]);
    const app = createApp(fixtureDir, fake);

    const res = await app.request("/v1/sessions/C1:1.1/messages", {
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

  it("registers the session-config tool only when agent.yaml allows it", async () => {
    const allowed = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const app = createApp(fixtureDir, allowed);
    await app.request("/v1/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(Object.keys(allowed.calls[0]?.mcpServers ?? {})).toContain("session-config");

    const disallowed = new FakeSdkClient([{ type: "done", finalText: "", sessionId: "s1" }]);
    const appNoConfig = createApp(fixtureDirNoSessionConfig, disallowed);
    await appNoConfig.request("/v1/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(Object.keys(disallowed.calls[0]?.mcpServers ?? {})).not.toContain("session-config");
  });

  it("rejects a request with no text field", async () => {
    const app = createApp(fixtureDir, new FakeSdkClient([]));
    const res = await app.request("/v1/sessions/C1:1.1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});
