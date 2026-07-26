import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { createLogger } from "@my-agent-platform/logger";
import { MemorySessionStore } from "@my-agent-platform/session-store";
import { Hono } from "hono";
import type { TaskQueue, WorkerTask } from "../src/queue/taskQueue.js";
import { createReceiverHandler } from "../src/receiver.js";

const SECRET = "sekrit";
const BOT_ID = "U_BOT";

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

  it("enqueues a task for an app_mention", async () => {
    const enqueued: WorkerTask[] = [];
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, new MemorySessionStore());

    const res = await post(app, {
      type: "event_callback",
      event: { type: "app_mention", channel: "C1", ts: "1.1", text: `<@${BOT_ID}> hi` },
    });

    expect(res.status).toBe(200);
    expect(enqueued).toEqual([{ channel: "C1", threadTs: "1.1", text: "hi" }]);
  });

  it("enqueues a thread_message only when the thread is a known session", async () => {
    const enqueued: WorkerTask[] = [];
    const sessionStore = new MemorySessionStore();
    const app = buildApp({ enqueue: async (t) => void enqueued.push(t) }, sessionStore);

    // Unknown thread: should be ignored.
    await post(app, {
      type: "event_callback",
      event: { type: "message", channel: "C1", ts: "2.1", thread_ts: "1.1", text: "continuing" },
    });
    expect(enqueued).toHaveLength(0);

    // Now the thread is a known session: should be enqueued.
    await sessionStore.create("C1", "1.1");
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
    expect(enqueued).toEqual([{ channel: "C1", threadTs: "1.1", text: "continuing again" }]);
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
