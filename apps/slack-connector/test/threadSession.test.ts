import { describe, expect, it } from "bun:test";
import { classifySlackEvent } from "../src/slack/threadSession.js";

const BOT_ID = "U_BOT";

describe("classifySlackEvent", () => {
  it("ignores the bot's own messages", () => {
    expect(
      classifySlackEvent(
        { type: "message", channel: "C1", ts: "1.1", bot_id: "B1", user: BOT_ID },
        BOT_ID,
      ),
    ).toEqual({ kind: "ignore" });
  });

  it("ignores messages with a subtype (edits, joins, etc.)", () => {
    expect(
      classifySlackEvent(
        { type: "message", channel: "C1", ts: "1.1", subtype: "message_changed" },
        BOT_ID,
      ),
    ).toEqual({ kind: "ignore" });
  });

  it("treats a top-level app_mention as a mention, using its own ts as the thread root", () => {
    const result = classifySlackEvent(
      { type: "app_mention", channel: "C1", ts: "100.1", text: `<@${BOT_ID}> hello` },
      BOT_ID,
    );
    expect(result).toEqual({ kind: "mention", channel: "C1", threadTs: "100.1", text: "hello" });
  });

  it("treats an app_mention inside an existing thread as a mention with the thread's root ts", () => {
    const result = classifySlackEvent(
      {
        type: "app_mention",
        channel: "C1",
        ts: "100.2",
        thread_ts: "100.1",
        text: `<@${BOT_ID}> again`,
      },
      BOT_ID,
    );
    expect(result).toEqual({ kind: "mention", channel: "C1", threadTs: "100.1", text: "again" });
  });

  it("treats a plain message inside a thread as thread_message (mention not required)", () => {
    const result = classifySlackEvent(
      { type: "message", channel: "C1", ts: "100.2", thread_ts: "100.1", text: "continuing" },
      BOT_ID,
    );
    expect(result).toEqual({
      kind: "thread_message",
      channel: "C1",
      threadTs: "100.1",
      text: "continuing",
    });
  });

  it("ignores a plain top-level message with no thread and no mention", () => {
    expect(
      classifySlackEvent(
        { type: "message", channel: "C1", ts: "100.1", text: "random chatter" },
        BOT_ID,
      ),
    ).toEqual({ kind: "ignore" });
  });

  it("treats a top-level DM message as a mention, since DMs never send app_mention", () => {
    const result = classifySlackEvent(
      { type: "message", channel: "D1", channel_type: "im", ts: "100.1", text: "hi" },
      BOT_ID,
    );
    expect(result).toEqual({ kind: "mention", channel: "D1", threadTs: "100.1", text: "hi" });
  });
});
