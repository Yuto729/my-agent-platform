import { describe, expect, it } from "bun:test";
import { createLogger } from "@my-agent-platform/logger";
import { MemorySessionStore } from "@my-agent-platform/session-store";
import type { AgentEvent } from "@my-agent-platform/shared-types";
import type { SlackChatClient } from "../src/slack/streamingReply.js";
import { processTask } from "../src/worker.js";

function fakeSlackClient() {
  const updates: string[] = [];
  const client: SlackChatClient = {
    postMessage: async () => ({ ts: "500.1" }),
    update: async ({ text }) => {
      updates.push(text);
    },
  };
  return { client, updates };
}

async function* fakeEvents(events: AgentEvent[]): AsyncGenerator<AgentEvent> {
  for (const e of events) yield e;
}

describe("processTask", () => {
  it("streams text deltas to Slack and persists the sdk resume id on done", async () => {
    const { client, updates } = fakeSlackClient();
    const sessionStore = new MemorySessionStore();
    const logger = createLogger("test");

    await processTask(
      { channel: "C1", threadTs: "1.1", text: "hi" },
      {
        slackClient: client,
        sessionStore,
        agentBaseUrl: "http://unused",
        logger,
        callAgentFn: () =>
          fakeEvents([
            { type: "text_delta", text: "Hello" },
            { type: "done", finalText: "Hello", sessionId: "sdk-abc" },
          ]),
      },
    );

    expect(updates.at(-1)).toBe("Hello");
    const session = await sessionStore.findByThread("C1", "1.1");
    expect(session?.sdkResumeId).toBe("sdk-abc");
  });

  it("posts an error message when the agent call throws", async () => {
    const { client, updates } = fakeSlackClient();
    const sessionStore = new MemorySessionStore();
    const logger = createLogger("test");

    // biome-ignore lint/correctness/useYield: this generator only ever throws, by design
    async function* throwing(): AsyncGenerator<AgentEvent> {
      throw new Error("boom");
    }

    await processTask(
      { channel: "C1", threadTs: "1.1", text: "hi" },
      {
        slackClient: client,
        sessionStore,
        agentBaseUrl: "http://unused",
        logger,
        callAgentFn: throwing,
      },
    );

    expect(updates.at(-1)).toContain("boom");
  });

  it("passes the stored sdkResumeId as resume on the next turn in the same thread", async () => {
    const { client } = fakeSlackClient();
    const sessionStore = new MemorySessionStore();
    const logger = createLogger("test");
    await sessionStore.create("C1", "1.1");
    await sessionStore.update("C1:1.1", { sdkResumeId: "sdk-prev" });

    let capturedResume: string | undefined;
    await processTask(
      { channel: "C1", threadTs: "1.1", text: "again" },
      {
        slackClient: client,
        sessionStore,
        agentBaseUrl: "http://unused",
        logger,
        callAgentFn: (_baseUrl, _sessionId, request) => {
          capturedResume = request.resume;
          return fakeEvents([{ type: "done", finalText: "ok", sessionId: "sdk-prev" }]);
        },
      },
    );

    expect(capturedResume).toBe("sdk-prev");
  });

  it("applies a model/effort override reported via the update_session_config tool_result", async () => {
    const { client } = fakeSlackClient();
    const sessionStore = new MemorySessionStore();
    const logger = createLogger("test");

    await processTask(
      { channel: "C1", threadTs: "1.1", text: "sonnetに変えて" },
      {
        slackClient: client,
        sessionStore,
        agentBaseUrl: "http://unused",
        logger,
        callAgentFn: () =>
          fakeEvents([
            {
              type: "tool_result",
              toolName: "update_session_config",
              output: JSON.stringify({ model: "claude-sonnet-5", effort: "high" }),
              isError: false,
            },
            { type: "done", finalText: "了解しました", sessionId: "sdk-1" },
          ]),
      },
    );

    const session = await sessionStore.findByThread("C1", "1.1");
    expect(session?.model).toBe("claude-sonnet-5");
    expect(session?.effort).toBe("high");
  });

  it("ignores an update_session_config tool_result marked as an error", async () => {
    const { client } = fakeSlackClient();
    const sessionStore = new MemorySessionStore();
    const logger = createLogger("test");

    await processTask(
      { channel: "C1", threadTs: "1.1", text: "hi" },
      {
        slackClient: client,
        sessionStore,
        agentBaseUrl: "http://unused",
        logger,
        callAgentFn: () =>
          fakeEvents([
            {
              type: "tool_result",
              toolName: "update_session_config",
              output: "modelまたはeffortのいずれかを指定してください",
              isError: true,
            },
            { type: "done", finalText: "ok", sessionId: "sdk-1" },
          ]),
      },
    );

    const session = await sessionStore.findByThread("C1", "1.1");
    expect(session?.model).toBeUndefined();
  });
});
