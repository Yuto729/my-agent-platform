function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing required env var: ${name}`);
  return value;
}

export function loadConfig() {
  return {
    // Cloud Run injects PORT and requires listening on it; SLACK_CONNECTOR_PORT is the local-dev override.
    port: Number(process.env.PORT ?? process.env.SLACK_CONNECTOR_PORT ?? 8080),
    slackBotToken: requireEnv("SLACK_BOT_TOKEN"),
    slackSigningSecret: requireEnv("SLACK_SIGNING_SECRET"),
    agentBaseUrl: process.env.AGENT_BASE_URL ?? "http://localhost:8081",
    internalTaskSecret: process.env.INTERNAL_TASK_SECRET ?? "dev-secret",
    /** This service's own public URL; also passed to apps/agent as PUBLIC_APP_BASE_URL so
     *  the two agree on the OAuth redirect_uri (see initiate_oauth / the callback route). */
    publicAppBaseUrl: process.env.PUBLIC_APP_BASE_URL,
    gcp: {
      projectId: process.env.GOOGLE_CLOUD_PROJECT,
      location: process.env.CLOUD_TASKS_LOCATION,
      queue: process.env.CLOUD_TASKS_QUEUE,
      /** This service's own public URL, needed so Cloud Tasks knows where to call back. */
      selfUrl: process.env.SLACK_CONNECTOR_SELF_URL,
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
