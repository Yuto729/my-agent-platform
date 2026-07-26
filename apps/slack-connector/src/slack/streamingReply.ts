import { toSlackMrkdwn } from "./markdownToMrkdwn.js";

export const THINKING_TEXT = "🤔 考え中…";
const DEFAULT_UPDATE_INTERVAL_MS = 1500;

export interface SlackChatClient {
  postMessage(args: { channel: string; thread_ts: string; text: string }): Promise<{ ts?: string }>;
  update(args: { channel: string; ts: string; text: string }): Promise<unknown>;
}

/**
 * Posts a "thinking" placeholder immediately, then throttled chat.update calls as text
 * streams in, so the user sees generation is in progress without flooding the Slack API.
 */
export class StreamingReply {
  private buffer = "";
  private ts: string | undefined;
  private lastFlushAt = 0;

  constructor(
    private readonly client: SlackChatClient,
    private readonly channel: string,
    private readonly threadTs: string,
    private readonly updateIntervalMs = DEFAULT_UPDATE_INTERVAL_MS,
  ) {}

  async start(): Promise<void> {
    const res = await this.client.postMessage({
      channel: this.channel,
      thread_ts: this.threadTs,
      text: THINKING_TEXT,
    });
    this.ts = res.ts;
    this.lastFlushAt = Date.now();
  }

  async appendDelta(text: string): Promise<void> {
    this.buffer += text;
    await this.flush(false);
  }

  async finish(finalText: string): Promise<void> {
    this.buffer = finalText;
    await this.flush(true);
  }

  async fail(message: string): Promise<void> {
    if (!this.ts) return;
    await this.client.update({
      channel: this.channel,
      ts: this.ts,
      text: `⚠️ エラーが発生しました: ${message}`,
    });
  }

  private async flush(force: boolean): Promise<void> {
    if (!this.ts) return;
    const now = Date.now();
    if (!force && now - this.lastFlushAt < this.updateIntervalMs) return;
    this.lastFlushAt = now;
    await this.client.update({
      channel: this.channel,
      ts: this.ts,
      text: this.buffer ? toSlackMrkdwn(this.buffer) : THINKING_TEXT,
    });
  }
}
