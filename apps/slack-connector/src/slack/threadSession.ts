export interface SlackEventLike {
  type: string;
  channel?: string;
  channel_type?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
}

export type Classification =
  | { kind: "ignore" }
  /** app_mention: always act on it (creates a new session, or continues if already inside a thread). */
  | { kind: "mention"; channel: string; threadTs: string; text: string }
  /** message inside a thread, no mention: only acted on if the receiver finds an existing session for it. */
  | { kind: "thread_message"; channel: string; threadTs: string; text: string };

function stripMention(text: string, botUserId: string): string {
  return text.replace(new RegExp(`<@${botUserId}>`, "g"), "").trim();
}

export function classifySlackEvent(event: SlackEventLike, botUserId: string): Classification {
  if (event.bot_id || event.user === botUserId) return { kind: "ignore" };
  if (event.subtype) return { kind: "ignore" };
  if (!event.channel || !event.ts) return { kind: "ignore" };

  const threadTs = event.thread_ts ?? event.ts;
  const text = stripMention(event.text ?? "", botUserId);

  if (event.type === "app_mention") {
    return { kind: "mention", channel: event.channel, threadTs, text };
  }

  // DMs never generate app_mention (there's no @mention concept in a 1:1 chat), so a plain
  // message there is the only signal we get — treat it like a mention so it can bootstrap
  // a session just like the first mention in a channel does.
  if (event.type === "message" && event.channel_type === "im") {
    return { kind: "mention", channel: event.channel, threadTs, text };
  }

  if (event.type === "message" && event.thread_ts) {
    return { kind: "thread_message", channel: event.channel, threadTs, text };
  }

  return { kind: "ignore" };
}
