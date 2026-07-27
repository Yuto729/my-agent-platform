import type { Logger } from "@my-agent-platform/logger";
import { exchangeCode } from "@my-agent-platform/oauth-store";
import type { OAuthTokenStore, PendingAuthorizationStore } from "@my-agent-platform/oauth-store";
import type { SessionStore } from "@my-agent-platform/session-store";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import type { Context } from "hono";
import type { SlackChatClient } from "./slack/streamingReply.js";

export interface OAuthCallbackDeps {
  providers: OAuthProviderConfig[];
  oauthTokenStore: OAuthTokenStore;
  pendingAuthorizationStore: PendingAuthorizationStore;
  sessionStore: SessionStore;
  slackClient: SlackChatClient;
  logger: Logger;
}

const GENERIC_FAILURE_HTML =
  "<html><body>認証に失敗しました。Slackでもう一度お試しください。</body></html>";
const SUCCESS_HTML = "<html><body>認証が完了しました。Slackに戻ってください。</body></html>";

/**
 * The platform's only public OAuth callback route (slack-connector is the only publicly
 * reachable service). Never echoes back the token, client_secret, or code_verifier in its
 * response body — only a static human-readable page, mirroring the "never let secrets reach
 * a surface the model or a browser can see" rule used throughout this feature.
 */
export function createOAuthCallbackHandler(deps: OAuthCallbackDeps) {
  const {
    providers,
    oauthTokenStore,
    pendingAuthorizationStore,
    sessionStore,
    slackClient,
    logger,
  } = deps;

  return async (c: Context) => {
    const providerId = c.req.param("providerId");
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.text("missing code or state", 400);
    }

    const pending = await pendingAuthorizationStore.consume(state);
    if (!pending || pending.providerId !== providerId) {
      return c.text(
        "この認証リンクは無効か、有効期限が切れています。もう一度お試しください。",
        400,
      );
    }

    const provider = providers.find((p) => p.id === providerId);
    if (!provider) {
      return c.text(`unknown provider: ${providerId}`, 400);
    }

    try {
      const token = await exchangeCode({
        config: provider,
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
        code,
        codeVerifier: pending.codeVerifier,
        redirectUri: pending.redirectUri,
      });

      await oauthTokenStore.save(providerId, {
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: token.expiresAt,
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
      });

      const session = await sessionStore.findById(pending.sessionId);
      if (session) {
        await slackClient.postMessage({
          channel: session.channel,
          thread_ts: session.threadTs,
          text: `✅ ${providerId} の認証が完了しました。`,
        });
      }

      return c.html(SUCCESS_HTML);
    } catch (error) {
      logger.error(
        { providerId, error: error instanceof Error ? error.message : String(error) },
        "oauth callback failed",
      );
      return c.html(GENERIC_FAILURE_HTML, 500);
    }
  };
}
