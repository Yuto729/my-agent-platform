import { describe, expect, it, mock } from "bun:test";
import { createLogger } from "@my-agent-platform/logger";
import {
  MemoryOAuthTokenStore,
  MemoryPendingAuthorizationStore,
} from "@my-agent-platform/oauth-store";
import { MemorySessionStore } from "@my-agent-platform/session-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { Hono } from "hono";
import { createOAuthCallbackHandler } from "../src/oauthCallback.js";
import type { SlackChatClient } from "../src/slack/streamingReply.js";

const readwiseProvider: OAuthProviderConfig = {
  id: "readwise",
  authorizationEndpoint: "https://readwise.io/o/authorize/",
  tokenEndpoint: "https://readwise.io/o/token/",
  registrationEndpoint: "https://readwise.io/o/register/",
  scopes: ["openid", "read", "write"],
  resource: "https://mcp2.readwise.io/mcp",
  mcpUrl: "https://mcp2.readwise.io/mcp",
  clientAuth: "dynamic",
};

function buildTestApp() {
  const oauthTokenStore = new MemoryOAuthTokenStore();
  const pendingAuthorizationStore = new MemoryPendingAuthorizationStore();
  const sessionStore = new MemorySessionStore();
  const postMessage = mock(async () => ({ ok: true }) as never);
  const slackClient: SlackChatClient = {
    postMessage,
    update: mock(async () => ({ ok: true }) as never),
    delete: mock(async () => ({ ok: true }) as never),
  };

  const app = new Hono();
  app.get(
    "/oauth/:providerId/callback",
    createOAuthCallbackHandler({
      providers: [readwiseProvider],
      oauthTokenStore,
      pendingAuthorizationStore,
      sessionStore,
      slackClient,
      logger: createLogger("test"),
    }),
  );

  return { app, oauthTokenStore, pendingAuthorizationStore, sessionStore, postMessage };
}

describe("oauth callback route", () => {
  it("exchanges the code, saves the token, and notifies the originating Slack thread", async () => {
    const { app, oauthTokenStore, pendingAuthorizationStore, sessionStore, postMessage } =
      buildTestApp();
    const session = await sessionStore.create("C1", "1.1", "default");
    await pendingAuthorizationStore.save({
      state: "state-1",
      providerId: "readwise",
      sessionId: session.sessionId,
      codeVerifier: "verifier-1",
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUri: "https://example.com/oauth/readwise/callback",
      createdAt: Date.now(),
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }),
        { status: 200 },
      )) as typeof fetch;

    try {
      const res = await app.request("/oauth/readwise/callback?code=code-1&state=state-1");
      expect(res.status).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const saved = await oauthTokenStore.get("readwise");
    expect(saved?.accessToken).toBe("at-1");
    expect(saved?.clientId).toBe("client-1"); // carried over from the pending record

    expect(postMessage).toHaveBeenCalledTimes(1);
    const [args] = postMessage.mock.calls[0] as [{ channel: string; thread_ts: string }];
    expect(args.channel).toBe("C1");
    expect(args.thread_ts).toBe("1.1");
  });

  it("returns 400 without leaking anything when state is unknown or already consumed", async () => {
    const { app } = buildTestApp();
    const res = await app.request("/oauth/readwise/callback?code=code-1&state=does-not-exist");
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).not.toContain("client_secret");
  });

  it("returns 400 when code or state query params are missing", async () => {
    const { app } = buildTestApp();
    const res = await app.request("/oauth/readwise/callback");
    expect(res.status).toBe(400);
  });
});
