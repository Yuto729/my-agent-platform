import type { SessionPatch, SessionRecord, SessionStore } from "./types.js";
import { toSessionId } from "./types.js";

export class MemorySessionStore implements SessionStore {
  private readonly bySessionId = new Map<string, SessionRecord>();

  async findByThread(channel: string, threadTs: string): Promise<SessionRecord | null> {
    return this.bySessionId.get(toSessionId(channel, threadTs)) ?? null;
  }

  async findById(sessionId: string): Promise<SessionRecord | null> {
    return this.bySessionId.get(sessionId) ?? null;
  }

  async create(channel: string, threadTs: string, agentName: string): Promise<SessionRecord> {
    const sessionId = toSessionId(channel, threadTs);
    const existing = this.bySessionId.get(sessionId);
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
    this.bySessionId.set(sessionId, record);
    return record;
  }

  async update(sessionId: string, patch: SessionPatch): Promise<SessionRecord> {
    const existing = this.bySessionId.get(sessionId);
    if (!existing) {
      throw new Error(`session not found: ${sessionId}`);
    }
    const updated: SessionRecord = { ...existing, ...patch, updatedAt: Date.now() };
    this.bySessionId.set(sessionId, updated);
    return updated;
  }
}
