import { createLogger } from "@my-agent-platform/logger";
import {
  OAUTH_PROVIDERS_YAML_PATH,
  createOAuthTokenStore,
  createPendingAuthorizationStore,
  loadOAuthProviders,
} from "@my-agent-platform/oauth-store";
import { createSessionStore } from "@my-agent-platform/session-store";
import { WebClient } from "@slack/web-api";
import { Hono } from "hono";
import { listAgents } from "./agentClient.js";
import type { Config } from "./config.js";
import { loadConfig } from "./config.js";
import { createOAuthCallbackHandler } from "./oauthCallback.js";
import { CloudTasksQueue } from "./queue/cloudTasksQueue.js";
import { LocalTaskQueue } from "./queue/localTaskQueue.js";
import type { TaskQueue, WorkerTask } from "./queue/taskQueue.js";
import { createReceiverHandler } from "./receiver.js";
import type { SlackChatClient } from "./slack/streamingReply.js";
import { processTask } from "./worker.js";

const logger = createLogger("slack-connector");

async function buildApp(config: Config) {
  const slackClient = new WebClient(config.slackBotToken);
  const sessionStore = await createSessionStore();
  const oauthProviders = loadOAuthProviders(OAUTH_PROVIDERS_YAML_PATH);
  const oauthTokenStore = await createOAuthTokenStore();
  const pendingAuthorizationStore = await createPendingAuthorizationStore();

  const auth = await slackClient.auth.test();
  const botUserId = String(auth.user_id);
  const knownAgentNames = await listAgents(config.agentBaseUrl);

  const chatClient: SlackChatClient = {
    postMessage: (args) => slackClient.chat.postMessage(args),
    update: (args) => slackClient.chat.update(args),
    delete: (args) => slackClient.chat.delete(args),
  };

  const handleTask = (task: WorkerTask) =>
    processTask(task, {
      slackClient: chatClient,
      sessionStore,
      agentBaseUrl: config.agentBaseUrl,
      logger,
    });

  const taskQueue: TaskQueue =
    config.gcp.projectId && config.gcp.location && config.gcp.queue && config.gcp.selfUrl
      ? new CloudTasksQueue({
          projectId: config.gcp.projectId,
          location: config.gcp.location,
          queue: config.gcp.queue,
          targetUrl: `${config.gcp.selfUrl}/internal/tasks/process`,
          internalTaskSecret: config.internalTaskSecret,
        })
      : new LocalTaskQueue(handleTask, logger);

  const app = new Hono();

  app.get("/healthz", (c) => c.text("ok"));

  app.post(
    "/slack/events",
    createReceiverHandler({
      signingSecret: config.slackSigningSecret,
      botUserId,
      taskQueue,
      sessionStore,
      logger,
      knownAgentNames,
    }),
  );

  app.get(
    "/oauth/:providerId/callback",
    createOAuthCallbackHandler({
      providers: oauthProviders,
      oauthTokenStore,
      pendingAuthorizationStore,
      sessionStore,
      slackClient: chatClient,
      logger,
    }),
  );

  // Cloud Tasks calls back into this route; a shared secret stands in for full OIDC
  // verification for now (documented as a hardening follow-up before real deployment).
  app.post("/internal/tasks/process", async (c) => {
    if (c.req.header("x-internal-task-secret") !== config.internalTaskSecret) {
      return c.text("forbidden", 403);
    }
    const task = (await c.req.json()) as WorkerTask;
    await handleTask(task);
    return c.text("", 200);
  });

  return app;
}

if (import.meta.main) {
  const config = loadConfig();
  const app = await buildApp(config);
  // The /internal/tasks/process route blocks on the full agent conversation
  // (which streams from apps/agent with its own heartbeat); give it room too.
  Bun.serve({ port: config.port, fetch: app.fetch, idleTimeout: 255 });
  logger.info({ port: config.port }, "slack-connector listening");
}

export { buildApp };
