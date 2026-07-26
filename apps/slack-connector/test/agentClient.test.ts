import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { callAgent, listAgents } from "../src/agentClient.js";

function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/agents") {
        return Response.json({ agents: ["default", "code-review"] });
      }
      if (url.pathname.endsWith("/messages")) {
        const body =
          sseFrame("heartbeat", {}) +
          sseFrame("text_delta", { type: "text_delta", text: "Hello" }) +
          sseFrame("heartbeat", {}) +
          sseFrame("done", { type: "done", finalText: "Hello", sessionId: "sdk-1" });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  baseUrl = `http://localhost:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

describe("listAgents", () => {
  it("fetches the agent app's known agent names", async () => {
    expect(await listAgents(baseUrl)).toEqual(["default", "code-review"]);
  });
});

describe("callAgent", () => {
  it("skips heartbeat frames and yields only real AgentEvents", async () => {
    const events = [];
    for await (const event of callAgent(baseUrl, "default", "C1:1.1", { text: "hi" })) {
      events.push(event);
    }
    expect(events).toEqual([
      { type: "text_delta", text: "Hello" },
      { type: "done", finalText: "Hello", sessionId: "sdk-1" },
    ]);
  });
});
