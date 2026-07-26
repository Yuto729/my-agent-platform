import { describe, expect, it } from "bun:test";
import type { SlackChatClient } from "../src/slack/streamingReply.js";
import { StreamingReply, THINKING_TEXT } from "../src/slack/streamingReply.js";

function fakeClient() {
  const posted: string[] = [];
  const updates: string[] = [];
  const deleted: string[] = [];
  let postCount = 0;
  const client: SlackChatClient = {
    postMessage: async ({ text }) => {
      posted.push(text);
      postCount += 1;
      return { ts: `post-${postCount}` };
    },
    update: async ({ text }) => {
      updates.push(text);
    },
    delete: async ({ ts }) => {
      deleted.push(ts);
    },
  };
  return { client, posted, updates, deleted };
}

describe("StreamingReply", () => {
  it("posts a thinking placeholder on start", async () => {
    const { client, posted } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1");
    await reply.start();
    expect(posted).toEqual([THINKING_TEXT]);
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

  it("finish() deletes the placeholder and posts the final text as a fresh message (no edited tag)", async () => {
    const { client, posted, deleted } = fakeClient();
    const reply = new StreamingReply(client, "C1", "1.1", 10_000);
    await reply.start();
    await reply.appendDelta("partial");
    await reply.finish("final answer");

    expect(deleted).toEqual(["post-1"]);
    expect(posted.at(-1)).toBe("final answer");
  });

  it("finish() still posts even if deleting the placeholder fails", async () => {
    const { client, posted } = fakeClient();
    client.delete = async () => {
      throw new Error("already gone");
    };
    const reply = new StreamingReply(client, "C1", "1.1");
    await reply.start();
    await reply.finish("final answer");
    expect(posted.at(-1)).toBe("final answer");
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
