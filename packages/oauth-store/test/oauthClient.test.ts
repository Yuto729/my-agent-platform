import { describe, expect, it, mock } from "bun:test";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { MemoryOAuthTokenStore } from "../src/memoryStore.js";
import {
  buildAuthorizationUrl,
  exchangeCode,
  generatePkcePair,
  generateState,
  getValidAccessToken,
  refreshAccessToken,
  resolveClient,
} from "../src/oauthClient.js";

const dynamicProvider: OAuthProviderConfig = {
  id: "readwise",
  authorizationEndpoint: "https://readwise.io/o/authorize/",
  tokenEndpoint: "https://readwise.io/o/token/",
  registrationEndpoint: "https://readwise.io/o/register/",
  scopes: ["openid", "read", "write"],
  resource: "https://mcp2.readwise.io/mcp",
  mcpUrl: "https://mcp2.readwise.io/mcp",
  clientAuth: "dynamic",
};

function fakeJsonResponse(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), { status: ok ? 200 : 400 });
}

describe("generatePkcePair / generateState", () => {
  it("generates a URL-safe verifier/challenge pair and a random state", () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThan(20);
    expect(codeChallenge).not.toBe(codeVerifier);
    expect(generateState()).not.toBe(generateState());
  });
});

describe("buildAuthorizationUrl", () => {
  it("includes PKCE, state, scope and resource params", () => {
    const url = buildAuthorizationUrl({
      config: dynamicProvider,
      clientId: "client-1",
      redirectUri: "https://example.com/oauth/readwise/callback",
      state: "state-1",
      codeChallenge: "challenge-1",
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://readwise.io/o/authorize/");
    expect(parsed.searchParams.get("client_id")).toBe("client-1");
    expect(parsed.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("state")).toBe("state-1");
    expect(parsed.searchParams.get("scope")).toBe("openid read write");
    expect(parsed.searchParams.get("resource")).toBe("https://mcp2.readwise.io/mcp");
  });
});

describe("resolveClient", () => {
  it("registers a dynamic client and returns its client_id/client_secret", async () => {
    const fetchMock = mock(async () =>
      fakeJsonResponse({ client_id: "new-client", client_secret: "s3cr3t" }),
    );
    const client = await resolveClient(
      dynamicProvider,
      "https://example.com/oauth/readwise/callback",
      fetchMock as unknown as typeof fetch,
    );
    expect(client).toEqual({ clientId: "new-client", clientSecret: "s3cr3t" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://readwise.io/o/register/");
    expect(JSON.parse(init.body as string).redirect_uris).toEqual([
      "https://example.com/oauth/readwise/callback",
    ]);
  });

  it("reads a static client_id/secret from env when clientAuth is static", async () => {
    const staticProvider: OAuthProviderConfig = {
      ...dynamicProvider,
      id: "notion",
      clientAuth: "static",
      clientIdEnv: "NOTION_CLIENT_ID",
      clientSecretEnv: "NOTION_CLIENT_SECRET",
      registrationEndpoint: undefined,
    };
    process.env.NOTION_CLIENT_ID = "static-id";
    process.env.NOTION_CLIENT_SECRET = "static-secret";
    try {
      const client = await resolveClient(
        staticProvider,
        "https://example.com/oauth/notion/callback",
      );
      expect(client).toEqual({ clientId: "static-id", clientSecret: "static-secret" });
    } finally {
      process.env.NOTION_CLIENT_ID = undefined;
      process.env.NOTION_CLIENT_SECRET = undefined;
    }
  });
});

describe("exchangeCode / refreshAccessToken", () => {
  it("exchanges a code for tokens via the token endpoint", async () => {
    const fetchMock = mock(async () =>
      fakeJsonResponse({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }),
    );
    const token = await exchangeCode(
      {
        config: dynamicProvider,
        clientId: "client-1",
        code: "code-1",
        codeVerifier: "verifier-1",
        redirectUri: "https://example.com/oauth/readwise/callback",
      },
      fetchMock as unknown as typeof fetch,
    );
    expect(token.accessToken).toBe("at-1");
    expect(token.refreshToken).toBe("rt-1");
    expect(token.expiresAt).toBeGreaterThan(Date.now());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://readwise.io/o/token/");
    const body = new URLSearchParams(init.body as string);
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code_verifier")).toBe("verifier-1");
  });

  it("throws on a non-ok token response", async () => {
    const fetchMock = mock(async () => fakeJsonResponse({}, false));
    await expect(
      exchangeCode(
        {
          config: dynamicProvider,
          clientId: "client-1",
          code: "bad-code",
          codeVerifier: "verifier-1",
          redirectUri: "https://example.com/oauth/readwise/callback",
        },
        fetchMock as unknown as typeof fetch,
      ),
    ).rejects.toThrow();
  });

  it("refreshes an access token via grant_type=refresh_token", async () => {
    const fetchMock = mock(async () =>
      fakeJsonResponse({ access_token: "at-2", expires_in: 3600 }),
    );
    const token = await refreshAccessToken(
      { config: dynamicProvider, clientId: "client-1", refreshToken: "rt-1" },
      fetchMock as unknown as typeof fetch,
    );
    expect(token.accessToken).toBe("at-2");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = new URLSearchParams(init.body as string);
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("rt-1");
  });
});

describe("getValidAccessToken", () => {
  it("returns null when no token has been saved for the provider", async () => {
    const store = new MemoryOAuthTokenStore();
    expect(await getValidAccessToken(dynamicProvider, store)).toBeNull();
  });

  it("returns the saved access token when it is not expired", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", {
      accessToken: "at-1",
      expiresAt: Date.now() + 60 * 60 * 1000,
      clientId: "client-1",
    });
    expect(await getValidAccessToken(dynamicProvider, store)).toBe("at-1");
  });

  it("refreshes an expiring token using the ORIGINAL client_id, not a freshly registered one", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", {
      accessToken: "stale-at",
      refreshToken: "rt-1",
      expiresAt: Date.now() - 1000,
      clientId: "original-client",
      clientSecret: "original-secret",
    });
    const fetchMock = mock(async () =>
      fakeJsonResponse({ access_token: "fresh-at", expires_in: 3600 }),
    );

    const accessToken = await getValidAccessToken(
      dynamicProvider,
      store,
      fetchMock as unknown as typeof fetch,
    );

    expect(accessToken).toBe("fresh-at");
    expect(fetchMock).toHaveBeenCalledTimes(1); // exactly one call: the refresh, no re-registration
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://readwise.io/o/token/");
    const body = new URLSearchParams(init.body as string);
    expect(body.get("client_id")).toBe("original-client");
    expect(body.get("client_secret")).toBe("original-secret");

    const updated = await store.get("readwise");
    expect(updated?.accessToken).toBe("fresh-at");
    expect(updated?.clientId).toBe("original-client"); // unchanged
  });

  it("falls back to the stale token if refresh fails, rather than throwing", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", {
      accessToken: "stale-at",
      refreshToken: "rt-1",
      expiresAt: Date.now() - 1000,
      clientId: "original-client",
    });
    const fetchMock = mock(async () => fakeJsonResponse({}, false));
    const accessToken = await getValidAccessToken(
      dynamicProvider,
      store,
      fetchMock as unknown as typeof fetch,
    );
    expect(accessToken).toBe("stale-at");
  });
});
