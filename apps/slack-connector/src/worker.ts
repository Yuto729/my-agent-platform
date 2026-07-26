import type { Logger } from "@my-agent-platform/logger";
import type { SessionStore } from "@my-agent-platform/session-store";
import type { AgentEvent, SendMessageRequest } from "@my-agent-platform/shared-types";
import { callAgent } from "./agentClient.js";
import type { SlackChatClient } from "./slack/streamingReply.js";
import { StreamingReply } from "./slack/streamingReply.js";

export interface WorkerTask {
  channel: string;
  threadTs: string;
  text: string;
}

export type CallAgentFn = (
  baseUrl: string,
  sessionId: string,
  request: SendMessageRequest,
) => AsyncGenerator<AgentEvent>;

export interface WorkerDeps {
  slackClient: SlackChatClient;
  sessionStore: SessionStore;
  agentBaseUrl: string;
  logger: Logger;
  callAgentFn?: CallAgentFn;
}

export async function processTask(task: WorkerTask, deps: WorkerDeps): Promise<void> {
  const { slackClient, sessionStore, agentBaseUrl, logger, callAgentFn = callAgent } = deps;

  const session = await sessionStore.create(task.channel, task.threadTs);
  const reply = new StreamingReply(slackClient, task.channel, task.threadTs);
  await reply.start();

  let finalText = "";
  try {
    for await (const event of callAgentFn(agentBaseUrl, session.sessionId, {
      text: task.text,
      resume: session.sdkResumeId,
      model: session.model,
      effort: session.effort,
    })) {
      switch (event.type) {
        case "text_delta":
          finalText += event.text;
          await reply.appendDelta(event.text);
          break;
        case "done":
          finalText = event.finalText || finalText;
          if (event.sessionId) {
            await sessionStore.update(session.sessionId, { sdkResumeId: event.sessionId });
          }
          break;
        case "error":
          logger.error(
            { sessionId: session.sessionId, message: event.message },
            "agent reported an error",
          );
          break;
        // tool_call / tool_result / thinking are intentionally not forwarded to Slack;
        // the agent app already logs them (see packages/logger) to keep the thread clean.
        default:
          break;
      }
    }
    await reply.finish(finalText || "(応答なし)");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ sessionId: session.sessionId, error: message }, "worker task failed");
    await reply.fail(message);
  }
}
