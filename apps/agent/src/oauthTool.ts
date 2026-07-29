import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  buildAuthorizationUrl,
  generatePkcePair,
  generateState,
  resolveClient,
} from "@my-agent-platform/oauth-store";
import type { PendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { z } from "zod";

export const OAUTH_SERVER_NAME = "oauth";
export const INITIATE_OAUTH_TOOL_NAME = "initiate_oauth";
export const INITIATE_OAUTH_TOOL_ALLOW_ENTRY = `mcp__${OAUTH_SERVER_NAME}__${INITIATE_OAUTH_TOOL_NAME}`;

export interface BuildOAuthServerParams {
  providers: OAuthProviderConfig[];
  pendingAuthorizationStore: PendingAuthorizationStore;
  /** This request's session id, bound into the pending authorization so the callback route
   *  (in apps/slack-connector) can look up which Slack thread to notify once auth completes. */
  sessionId: string;
  /** The platform's one public service (slack-connector); used to build the redirect_uri. */
  publicBaseUrl: string;
}

/** Builds the initiate_oauth tool description. Proactive framing ("authenticate before use")
 *  rather than reactive ("call this if you get an error") — the caller passes only providers
 *  that are NOT currently authenticated, so this list doubles as "what's gated right now". */
export function buildInitiateOauthDescription(providerIds: string[]): string {
  const list = providerIds.join(", ") || "(none configured)";
  return `認証が必要なMCP: ${list}。これらを使用する前に、本ツールで認可URLを取得し、ユーザーにそのURLへアクセスして認証するよう伝えること。`;
}

/**
 * A single tool, generic across providers. The model's only input is `providerId`, resolved
 * strictly against the fixed `oauth-providers.yaml` list passed in at boot — it can never
 * point authorization at an attacker-supplied endpoint, even via a prompt-injected Slack
 * message. Returns only the authorization URL; never a token, client_secret, or code_verifier.
 */
export function buildOAuthServer(params: BuildOAuthServerParams) {
  const { providers, pendingAuthorizationStore, sessionId, publicBaseUrl } = params;
  const providerIds = providers.map((p) => p.id);

  const initiateTool = tool(
    INITIATE_OAUTH_TOOL_NAME,
    buildInitiateOauthDescription(providerIds),
    {
      providerId: z
        .string()
        .describe(
          `認証したいプロバイダのID。利用可能な値: ${providerIds.join(", ") || "(none configured)"}`,
        ),
    },
    async (args: { providerId: string }) => {
      const config = providers.find((p) => p.id === args.providerId);
      if (!config) {
        return {
          content: [{ type: "text" as const, text: `unknown provider: ${args.providerId}` }],
          isError: true,
        };
      }

      const redirectUri = `${publicBaseUrl}/oauth/${config.id}/callback`;
      const client = await resolveClient(config, redirectUri);
      const { codeVerifier, codeChallenge } = generatePkcePair();
      const state = generateState();

      await pendingAuthorizationStore.save({
        state,
        providerId: config.id,
        sessionId,
        codeVerifier,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        redirectUri,
        createdAt: Date.now(),
      });

      const authorizationUrl = buildAuthorizationUrl({
        config,
        clientId: client.clientId,
        redirectUri,
        state,
        codeChallenge,
      });

      return { content: [{ type: "text" as const, text: authorizationUrl }] };
    },
  );

  return createSdkMcpServer({ name: OAUTH_SERVER_NAME, tools: [initiateTool] });
}
