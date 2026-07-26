import type { Logger } from "@my-agent-platform/logger";
import type { SessionStore } from "@my-agent-platform/session-store";
import type { Context } from "hono";
import type { TaskQueue } from "./queue/taskQueue.js";
import type { SlackEventLike } from "./slack/threadSession.js";
import { classifySlackEvent } from "./slack/threadSession.js";
import { verifySlackSignature } from "./slack/verifySignature.js";

export interface ReceiverDeps {
  signingSecret: string;
  botUserId: string;
  taskQueue: TaskQueue;
  sessionStore: SessionStore;
  logger: Logger;
}

interface SlackEventCallbackPayload {
  type: "event_callback";
  event: SlackEventLike;
}

interface SlackUrlVerificationPayload {
  type: "url_verification";
  challenge: string;
}

type SlackWebhookPayload =
  | SlackEventCallbackPayload
  | SlackUrlVerificationPayload
  | { type: string };

export function createReceiverHandler(deps: ReceiverDeps) {
  return async (c: Context) => {
    const body = await c.req.text();
    const timestamp = c.req.header("x-slack-request-timestamp") ?? "";
    const signature = c.req.header("x-slack-signature") ?? "";

    if (!verifySlackSignature({ signingSecret: deps.signingSecret, timestamp, body, signature })) {
      return c.text("invalid signature", 401);
    }

    const payload = JSON.parse(body) as SlackWebhookPayload;

    if (payload.type === "url_verification") {
      return c.json({ challenge: (payload as SlackUrlVerificationPayload).challenge });
    }

    if (payload.type === "event_callback") {
      await handleEvent((payload as SlackEventCallbackPayload).event, deps);
    }

    // Always ack fast; the actual agent run happens out-of-band via the task queue.
    return c.text("", 200);
  };
}

async function handleEvent(event: SlackEventLike, deps: ReceiverDeps): Promise<void> {
  const classification = classifySlackEvent(event, deps.botUserId);

  if (classification.kind === "ignore") return;

  if (classification.kind === "thread_message") {
    const existing = await deps.sessionStore.findByThread(
      classification.channel,
      classification.threadTs,
    );
    if (!existing) return; // not a thread we own; don't respond to unrelated chatter
  }

  await deps.taskQueue.enqueue({
    channel: classification.channel,
    threadTs: classification.threadTs,
    text: classification.text,
  });
}
