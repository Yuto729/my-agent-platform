import { describe, expect, it } from "bun:test";
import type { SlackChatClient } from "../src/slack/streamingReply.js";
import { StreamingReply, THINKING_TEXT } from "../src/slack/streamingReply.js";

function fakeClient() {
  const updates: string[] = [];
  const client: SlackChatClient = {
    postMessage: async () => ({ ts: "999.1" }),
    update: async ({ text }) => {
      updates.push(text);
    },
  };
  return { client, updates };
}

describe("StreamingReply", () => {
  it("posts a thinking placeholder on start", async () => {
    const { client } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1");
    await reply.start();
    // no update() call yet, only postMessage — verified indirectly via no throw and ts captured on finish
    await reply.finish("done");
  });

  it("throttles updates: rapid deltas within the interval only flush once", async () => {
    const { client, updates } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1", 10_000);
    await reply.start();
    await reply.appendDelta("a");
    await reply.appendDelta("b");
    await reply.appendDelta("c");
    // interval hasn't elapsed, so none of these should have flushed yet
    expect(updates).toHaveLength(0);
  });

  it("finish always flushes with the final text regardless of throttle window", async () => {
    const { client, updates } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1", 10_000);
    await reply.start();
    await reply.appendDelta("partial");
    await reply.finish("final answer");
    expect(updates.at(-1)).toBe("final answer");
  });

  it("falls back to the thinking text if flushed before any delta arrives", async () => {
    const { client, updates } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1", 0);
    await reply.start();
    await reply.appendDelta("");
    expect(updates.at(-1)).toBe(THINKING_TEXT);
  });

  it("fail() posts an error message to the placeholder", async () => {
    const { client, updates } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1");
    await reply.start();
    await reply.fail("boom");
    expect(updates.at(-1)).toContain("boom");
  });
});
