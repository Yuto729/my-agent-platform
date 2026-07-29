import { describe, expect, it } from "bun:test";
import { MemoryPendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import {
  INITIATE_OAUTH_TOOL_ALLOW_ENTRY,
  INITIATE_OAUTH_TOOL_NAME,
  OAUTH_SERVER_NAME,
  buildInitiateOauthDescription,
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

describe("buildInitiateOauthDescription", () => {
  it("proactively lists which MCPs need auth, without the old error-triggered/example-name phrasing", () => {
    const description = buildInitiateOauthDescription(["readwise"]);
    expect(description).toContain("認証が必要なMCP: readwise");
    expect(description).toContain("使用する前に");
    expect(description).not.toContain("Readwiseなど");
    expect(description).not.toContain("エラーになったとき");
  });

  it("lists multiple unauthenticated providers by name", () => {
    expect(buildInitiateOauthDescription(["readwise", "notion"])).toContain(
      "認証が必要なMCP: readwise, notion",
    );
  });

  it("falls back to a placeholder when no providers are configured", () => {
    expect(buildInitiateOauthDescription([])).toContain("(none configured)");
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
