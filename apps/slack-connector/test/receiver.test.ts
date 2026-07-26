import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { createLogger } from "@my-agent-platform/logger";
import { MemorySessionStore } from "@my-agent-platform/session-store";
import { Hono } from "hono";
import type { TaskQueue, WorkerTask } from "../src/queue/taskQueue.js";
import { createReceiverHandler } from "../src/receiver.js";

const SECRET = "sekrit";
const BOT_ID = "U_BOT";
const KNOWN_AGENTS = ["default", "code-review"];

function sign(timestamp: string, body: string): string {
  return `v0=${createHmac("sha256", SECRET).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

function buildApp(taskQueue: TaskQueue, sessionStore: MemorySessionStore) {
  const app = new Hono();
  app.post(
    "/slack/events",
    createReceiverHandler({
      signingSecret: SECRET,
      botUserId: BOT_ID,
      taskQueue,
      sessionStore,
      logger: createLogger("test"),
      knownAgentNames: KNOWN_AGENTS,
    }),
  );
  return app;
}

async function post(app: Hono, payload: unknown) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  return app.request("/slack/events", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": sign(timestamp, body),
    },
    body,
  });
}

describe("receiver", () => {
  it("rejects requests with an invalid signature", async () => {
    const app = buildApp({ enqueue: async () => {} }, new MemorySessionStore());
    const res = await app.request("/slack/events", {
      method: "POST",
      headers: { "x-slack-request-timestamp": "1", "x-slack-signature": "v0=bad" },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("responds to url_verification with the challenge", async () => {
    const app = buildApp({ enqueue: async () => {} }, new MemorySessionStore());
    const res = await post(app, { type: "url_verification", challenge: "abc123" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: "abc123" });
  });

  it("falls back to the default agent and flags a notice when no directive is given at thread start", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);

    const res = await post(app, {
      type: "event_callback",
      event: { type: "app_mention", channel: "C1", ts: "1.1", text: `<@${BOT_ID}> hi` },
    });

    expect(res.status).toBe(200);
    expect(enqueued).toEqual([
      { channel: "C1", threadTs: "1.1", text: "hi", agentName: "default", fallbackNotice: true },
    ]);
    expect((await sessionStore.findByThread("C1", "1.1"))?.agentName).toBe("default");
  });

  it("uses the explicitly directed agent at thread start, with no fallback notice", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);

    await post(app, {
      type: "event_callback",
      event: {
        type: "app_mention",
        channel: "C1",
        ts: "1.1",
        text: `<@${BOT_ID}> code-review\nこのPRを見て`,
      },
    });

    expect(enqueued).toEqual([
      {
        channel: "C1",
        threadTs: "1.1",
        text: "このPRを見て",
        agentName: "code-review",
        fallbackNotice: false,
      },
    ]);
  });

  it("recognizes the directive when the mention, agent name, and instruction are each on their own line", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);

    // e.g. user types "@bot", presses enter, types "code-review", presses enter, types the instruction.
    await post(app, {
      type: "event_callback",
      event: {
        type: "app_mention",
        channel: "C1",
        ts: "1.1",
        text: `<@${BOT_ID}>\ncode-review\nこのPRを見て`,
      },
    });

    expect(enqueued).toEqual([
      {
        channel: "C1",
        threadTs: "1.1",
        text: "このPRを見て",
        agentName: "code-review",
        fallbackNotice: false,
      },
    ]);
  });

  it("keeps the thread's original agent when a later mention has no directive", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);
    await sessionStore.create("C1", "1.1", "code-review");

    await post(app, {
      type: "event_callback",
      event: {
        type: "app_mention",
        channel: "C1",
        ts: "1.2",
        thread_ts: "1.1",
        text: `<@${BOT_ID}> 続けて`,
      },
    });

    expect(enqueued).toEqual([
      {
        channel: "C1",
        threadTs: "1.1",
        text: "続けて",
        agentName: "code-review",
        fallbackNotice: false,
      },
    ]);
  });

  it("never switches the thread's agent, even on re-mention with what looks like a directive", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);
    await sessionStore.create("C1", "1.1", "default");

    await post(app, {
      type: "event_callback",
      event: {
        type: "app_mention",
        channel: "C1",
        ts: "1.2",
        thread_ts: "1.1",
        text: `<@${BOT_ID}> code-review\nこれからはこっちで`,
      },
    });

    // No directive parsing once a thread has a session: the whole text (including
    // the word "code-review") is passed through verbatim as the instruction.
    expect(enqueued).toEqual([
      {
        channel: "C1",
        threadTs: "1.1",
        text: "code-review\nこれからはこっちで",
        agentName: "default",
        fallbackNotice: false,
      },
    ]);
    expect((await sessionStore.findByThread("C1", "1.1"))?.agentName).toBe("default");
  });

  it("enqueues a thread_message only when the thread is a known session, using its bound agent", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);

    // Unknown thread: should be ignored.
    await post(app, {
      type: "event_callback",
      event: { type: "message", channel: "C1", ts: "2.1", thread_ts: "1.1", text: "continuing" },
    });
    expect(enqueued).toHaveLength(0);

    // Now the thread is a known session: should be enqueued with its bound agent.
    await sessionStore.create("C1", "1.1", "code-review");
    await post(app, {
      type: "event_callback",
      event: {
        type: "message",
        channel: "C1",
        ts: "2.2",
        thread_ts: "1.1",
        text: "continuing again",
      },
    });
    expect(enqueued).toEqual([
      {
        channel: "C1",
        threadTs: "1.1",
        text: "continuing again",
        agentName: "code-review",
        fallbackNotice: false,
      },
    ]);
  });

  it("ignores the bot's own messages", async () => {
    const enqueued: WorkerTask[] = [];
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, new MemorySessionStore());

    await post(app, {
      type: "event_callback",
      event: { type: "message", channel: "C1", ts: "1.1", bot_id: "B1", user: BOT_ID, text: "hi" },
    });

    expect(enqueued).toHaveLength(0);
  });
});
