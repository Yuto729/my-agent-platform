import type { Logger } from "@my-agent-platform/logger";
import type { SessionStore } from "@my-agent-platform/session-store";
import { DEFAULT_AGENT_NAME } from "@my-agent-platform/shared-types";
import type { Context } from "hono";
import type { TaskQueue } from "./queue/taskQueue.js";
import { parseAgentDirective } from "./slack/agentDirective.js";
import type { SlackEventLike } from "./slack/threadSession.js";
import { classifySlackEvent } from "./slack/threadSession.js";
import { verifySlackSignature } from "./slack/verifySignature.js";

export interface ReceiverDeps {
  signingSecret: string;
  botUserId: string;
  taskQueue: TaskQueue;
  sessionStore: SessionStore;
  logger: Logger;
  /** Snapshot of `agents/<name>/` directories, used to recognize `@bot agent-name` directives. */
  knownAgentNames: readonly string[];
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
    await deps.taskQueue.enqueue({
      channel: classification.channel,
      threadTs: classification.threadTs,
      text: classification.text,
      agentName: existing.agentName,
      fallbackNotice: false,
    });
    return;
  }

  // classification.kind === "mention"
  const existing = await deps.sessionStore.findByThread(
    classification.channel,
    classification.threadTs,
  );

  // Once a thread has a session, its agent is locked in — no directive parsing,
  // so a word that happens to match an agent name is never eaten out of the
  // instruction text, and no resume-across-agents correctness concerns apply.
  if (existing) {
    await deps.taskQueue.enqueue({
      channel: classification.channel,
      threadTs: classification.threadTs,
      text: classification.text,
      agentName: existing.agentName,
      fallbackNotice: false,
    });
    return;
  }

  // New thread: this is the only point where a directive is recognized.
  const directive = parseAgentDirective(classification.text, deps.knownAgentNames);
  const agentName = directive.agentName ?? DEFAULT_AGENT_NAME;
  const fallbackNotice = !directive.agentName;

  await deps.sessionStore.create(classification.channel, classification.threadTs, agentName);
  await deps.taskQueue.enqueue({
    channel: classification.channel,
    threadTs: classification.threadTs,
    text: directive.instruction,
    agentName,
    fallbackNotice,
  });
}
