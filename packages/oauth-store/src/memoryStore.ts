import type {
  OAuthTokenRecord,
  OAuthTokenSave,
  OAuthTokenStore,
  PendingAuthorization,
  PendingAuthorizationStore,
} from "./types.js";
import { PENDING_AUTHORIZATION_TTL_MS } from "./types.js";

export class MemoryOAuthTokenStore implements OAuthTokenStore {
  private readonly byProviderId = new Map<string, OAuthTokenRecord>();

  async get(providerId: string): Promise<OAuthTokenRecord | null> {
    return this.byProviderId.get(providerId) ?? null;
  }

  async save(providerId: string, record: OAuthTokenSave): Promise<OAuthTokenRecord> {
    const saved: OAuthTokenRecord = { providerId, ...record, updatedAt: Date.now() };
    this.byProviderId.set(providerId, saved);
    return saved;
  }
}

export class MemoryPendingAuthorizationStore implements PendingAuthorizationStore {
  private readonly byState = new Map<string, PendingAuthorization>();

  async save(pending: PendingAuthorization): Promise<void> {
    this.byState.set(pending.state, pending);
  }

  async consume(state: string): Promise<PendingAuthorization | null> {
    const found = this.byState.get(state);
    this.byState.delete(state);
    if (!found) return null;
    if (Date.now() - found.createdAt > PENDING_AUTHORIZATION_TTL_MS) return null;
    return found;
  }
}
