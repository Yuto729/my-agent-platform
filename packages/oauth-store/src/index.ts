import { MemoryOAuthTokenStore, MemoryPendingAuthorizationStore } from "./memoryStore.js";
import type { OAuthTokenStore, PendingAuthorizationStore } from "./types.js";

export * from "./types.js";
export * from "./memoryStore.js";
export * from "./oauthClient.js";
export * from "./loadOAuthProviders.js";

export const OAUTH_PROVIDERS_YAML_PATH = new URL("../oauth-providers.yaml", import.meta.url)
  .pathname;

/** Firestore backend is only wired up when GOOGLE_CLOUD_PROJECT is set; otherwise falls back
 *  to an in-memory store. NOTE: because apps/agent and apps/slack-connector run as separate
 *  Cloud Run services/processes, the in-memory fallback only works for single-process local
 *  dev/tests — the Slack/phone OAuth callback flow needs GOOGLE_CLOUD_PROJECT set (or a
 *  Firestore emulator) to actually complete end-to-end across both services. */
export async function createOAuthTokenStore(): Promise<OAuthTokenStore> {
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) return new MemoryOAuthTokenStore();
  const { FirestoreOAuthTokenStore } = await import("./firestoreStore.js");
  return new FirestoreOAuthTokenStore(projectId);
}

export async function createPendingAuthorizationStore(): Promise<PendingAuthorizationStore> {
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) return new MemoryPendingAuthorizationStore();
  const { FirestorePendingAuthorizationStore } = await import("./firestoreStore.js");
  return new FirestorePendingAuthorizationStore(projectId);
}
