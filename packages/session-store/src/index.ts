import { MemorySessionStore } from "./memoryStore.js";
import type { SessionStore } from "./types.js";

export * from "./types.js";
export { MemorySessionStore } from "./memoryStore.js";

/**
 * Firestore backend is only wired up when GOOGLE_CLOUD_PROJECT is set;
 * otherwise falls back to an in-memory store (single-instance dev use).
 */
export async function createSessionStore(): Promise<SessionStore> {
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) {
    return new MemorySessionStore();
  }
  const { FirestoreSessionStore } = await import("./firestoreStore.js");
  return new FirestoreSessionStore(projectId);
}
