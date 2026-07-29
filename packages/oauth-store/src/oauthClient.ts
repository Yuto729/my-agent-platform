import { createHash, randomBytes } from "node:crypto";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import type { OAuthTokenStore } from "./types.js";

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function generateState(): string {
  return randomBytes(24).toString("base64url");
}

export interface RegisteredClient {
  clientId: string;
  clientSecret?: string;
}

/** Resolves this provider's OAuth client credentials via Dynamic Client Registration
 *  (RFC 7591) or a statically configured client_id/secret read from env. Never logs the
 *  registration response body. */
export async function resolveClient(
  config: OAuthProviderConfig,
  redirectUri: string,
  fetchFn: typeof fetch = fetch,
): Promise<RegisteredClient> {
  if (config.clientAuth === "static") {
    const clientId = config.clientIdEnv ? process.env[config.clientIdEnv] : undefined;
    if (!clientId) {
      throw new Error(`missing env var ${config.clientIdEnv} for provider ${config.id}`);
    }
    const clientSecret = config.clientSecretEnv ? process.env[config.clientSecretEnv] : undefined;
    return { clientId, clientSecret };
  }

  if (!config.registrationEndpoint) {
    throw new Error(`provider ${config.id} has clientAuth: dynamic but no registrationEndpoint`);
  }
  const res = await fetchFn(config.registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `my-agent-platform-${config.id}`,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) {
    throw new Error(`client registration failed for provider ${config.id}: ${res.status}`);
  }
  const body = (await res.json()) as { client_id: string; client_secret?: string };
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

export function buildAuthorizationUrl(params: {
  config: OAuthProviderConfig;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const { config, clientId, redirectUri, state, codeChallenge } = params;
  const url = new URL(config.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  if (config.scopes.length > 0) url.searchParams.set("scope", config.scopes.join(" "));
  if (config.resource) url.searchParams.set("resource", config.resource);
  return url.toString();
}

export interface TokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

function toTokenResponse(body: {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}): TokenResponse {
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: body.expires_in ? Date.now() + body.expires_in * 1000 : undefined,
  };
}

export async function exchangeCode(
  params: {
    config: OAuthProviderConfig;
    clientId: string;
    clientSecret?: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<TokenResponse> {
  const { config, clientId, clientSecret, code, codeVerifier, redirectUri } = params;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
  });
  if (clientSecret) body.set("client_secret", clientSecret);

  const res = await fetchFn(config.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(`token exchange failed for provider ${config.id}: ${res.status}`);
  }
  return toTokenResponse(
    (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number },
  );
}

export async function refreshAccessToken(
  params: {
    config: OAuthProviderConfig;
    clientId: string;
    clientSecret?: string;
    refreshToken: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<TokenResponse> {
  const { config, clientId, clientSecret, refreshToken } = params;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });
  if (clientSecret) body.set("client_secret", clientSecret);

  const res = await fetchFn(config.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(`token refresh failed for provider ${config.id}: ${res.status}`);
  }
  return toTokenResponse(
    (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number },
  );
}

/**
 * Returns a usable access token for `provider`, refreshing it first if it is expiring within
 * the next minute. Reuses the client_id/client_secret that were used to obtain the token
 * (never re-registers a client for refresh — refresh_tokens are bound to their client).
 * Returns null only when no token has ever been saved (the caller should then simply not
 * register that provider's MCP server for this request, rather than erroring).
 */
export async function getValidAccessToken(
  provider: OAuthProviderConfig,
  tokenStore: OAuthTokenStore,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const record = await tokenStore.get(provider.id);
  if (!record) return null;

  const isExpiringSoon = record.expiresAt !== undefined && record.expiresAt < Date.now() + 60_000;
  if (!isExpiringSoon || !record.refreshToken) return record.accessToken;

  try {
    const refreshed = await refreshAccessToken(
      {
        config: provider,
        clientId: record.clientId,
        clientSecret: record.clientSecret,
        refreshToken: record.refreshToken,
      },
      fetchFn,
    );
    await tokenStore.save(provider.id, {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? record.refreshToken,
      expiresAt: refreshed.expiresAt,
      clientId: record.clientId,
      clientSecret: record.clientSecret,
    });
    return refreshed.accessToken;
  } catch {
    // Fall back to the possibly-stale token; the MCP call itself will surface a 401 if it
    // truly no longer works, which is what prompts the agent to call initiate_oauth again.
    return record.accessToken;
  }
}
