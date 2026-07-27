import { describe, expect, it } from "bun:test";
import { MemoryPendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import {
  INITIATE_OAUTH_TOOL_ALLOW_ENTRY,
  INITIATE_OAUTH_TOOL_NAME,
  OAUTH_SERVER_NAME,
  buildOAuthServer,
} from "../src/oauthTool.js";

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

describe("oauthTool constants", () => {
  it("names things consistently with the allowlist entry format used elsewhere", () => {
    expect(OAUTH_SERVER_NAME).toBe("oauth");
    expect(INITIATE_OAUTH_TOOL_NAME).toBe("initiate_oauth");
    expect(INITIATE_OAUTH_TOOL_ALLOW_ENTRY).toBe("mcp__oauth__initiate_oauth");
  });
});

describe("buildOAuthServer", () => {
  it("builds an in-process MCP server exposing the initiate_oauth tool", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ client_id: "client-1", client_secret: "secret-1" }), {
        status: 200,
      })) as typeof fetch;

    try {
      const pendingStore = new MemoryPendingAuthorizationStore();
      const server = buildOAuthServer({
        providers: [readwiseProvider],
        pendingAuthorizationStore: pendingStore,
        sessionId: "C1:1.1",
        publicBaseUrl: "https://slack-connector.example.run.app",
      });

      expect(server).toBeDefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
