export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface SessionRecord {
  /** Deterministic id: `${channel}:${threadTs}` */
  sessionId: string;
  channel: string;
  threadTs: string;
  /** Which `agents/<name>/` config this thread is bound to; fixed at thread start, program-decided. */
  agentName: string;
  /** The Agent SDK's own session id, used for `resume` on subsequent turns. */
  sdkResumeId?: string;
  /** Conversational overrides (e.g. "モデルをsonnetに変えて") applied on top of agent.yaml defaults. */
  model?: string;
  effort?: Effort;
  createdAt: number;
  updatedAt: number;
}

// agentName is intentionally not patchable: once a thread has a session, its agent is
// locked in for the thread's lifetime (see apps/slack-connector/src/receiver.ts).
export type SessionPatch = Partial<Pick<SessionRecord, "sdkResumeId" | "model" | "effort">>;

export interface SessionStore {
  findByThread(channel: string, threadTs: string): Promise<SessionRecord | null>;
  findById(sessionId: string): Promise<SessionRecord | null>;
  create(channel: string, threadTs: string, agentName: string): Promise<SessionRecord>;
  update(sessionId: string, patch: SessionPatch): Promise<SessionRecord>;
}

export function toSessionId(channel: string, threadTs: string): string {
  return `${channel}:${threadTs}`;
}
