import { Firestore } from "@google-cloud/firestore";
import type { SessionPatch, SessionRecord, SessionStore } from "./types.js";
import { toSessionId } from "./types.js";

const COLLECTION = "agent_sessions";

/**
 * Production session store backed by Firestore. Only instantiated when
 * GOOGLE_CLOUD_PROJECT is configured (see `createSessionStore` in index.ts);
 * not covered by unit tests in this repo since it requires live GCP credentials.
 */
export class FirestoreSessionStore implements SessionStore {
  private readonly db: Firestore;

  constructor(projectId: string) {
    this.db = new Firestore({ projectId });
  }

  async findByThread(channel: string, threadTs: string): Promise<SessionRecord | null> {
    return this.findById(toSessionId(channel, threadTs));
  }

  async findById(sessionId: string): Promise<SessionRecord | null> {
    const doc = await this.db.collection(COLLECTION).doc(sessionId).get();
    return doc.exists ? (doc.data() as SessionRecord) : null;
  }

  async create(channel: string, threadTs: string, agentName: string): Promise<SessionRecord> {
    const sessionId = toSessionId(channel, threadTs);
    const existing = await this.findById(sessionId);
    if (existing) return existing;

    const now = Date.now();
    const record: SessionRecord = {
      sessionId,
      channel,
      threadTs,
      agentName,
      createdAt: now,
      updatedAt: now,
    };
    await this.db.collection(COLLECTION).doc(sessionId).set(record);
    return record;
  }

  async update(sessionId: string, patch: SessionPatch): Promise<SessionRecord> {
    const ref = this.db.collection(COLLECTION).doc(sessionId);
    const doc = await ref.get();
    if (!doc.exists) {
      throw new Error(`session not found: ${sessionId}`);
    }
    const updated: SessionRecord = {
      ...(doc.data() as SessionRecord),
      ...patch,
      updatedAt: Date.now(),
    };
    await ref.set(updated);
    return updated;
  }
}
