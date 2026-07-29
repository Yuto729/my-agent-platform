import { Firestore } from "@google-cloud/firestore";
import type {
  OAuthTokenRecord,
  OAuthTokenSave,
  OAuthTokenStore,
  PendingAuthorization,
  PendingAuthorizationStore,
} from "./types.js";
import { PENDING_AUTHORIZATION_TTL_MS } from "./types.js";

const TOKENS_COLLECTION = "oauth_tokens";
const PENDING_COLLECTION = "oauth_pending_authorizations";

/** Only instantiated when GOOGLE_CLOUD_PROJECT is set (see createOAuthTokenStore in index.ts);
 *  not covered by unit tests since it requires live GCP credentials, same as FirestoreSessionStore. */
export class FirestoreOAuthTokenStore implements OAuthTokenStore {
  private readonly db: Firestore;

  constructor(projectId: string) {
    // Optional fields (e.g. clientSecret for a dynamically-registered public client that
    // never gets one) are explicitly `undefined` rather than omitted, which the Firestore
    // SDK rejects unless told to drop them instead of erroring.
    this.db = new Firestore({ projectId, ignoreUndefinedProperties: true });
  }

  async get(providerId: string): Promise<OAuthTokenRecord | null> {
    const doc = await this.db.collection(TOKENS_COLLECTION).doc(providerId).get();
    return doc.exists ? (doc.data() as OAuthTokenRecord) : null;
  }

  async save(providerId: string, record: OAuthTokenSave): Promise<OAuthTokenRecord> {
    const saved: OAuthTokenRecord = { providerId, ...record, updatedAt: Date.now() };
    await this.db.collection(TOKENS_COLLECTION).doc(providerId).set(saved);
    return saved;
  }
}

export class FirestorePendingAuthorizationStore implements PendingAuthorizationStore {
  private readonly db: Firestore;

  constructor(projectId: string) {
    // Optional fields (e.g. clientSecret for a dynamically-registered public client that
    // never gets one) are explicitly `undefined` rather than omitted, which the Firestore
    // SDK rejects unless told to drop them instead of erroring.
    this.db = new Firestore({ projectId, ignoreUndefinedProperties: true });
  }

  async save(pending: PendingAuthorization): Promise<void> {
    await this.db.collection(PENDING_COLLECTION).doc(pending.state).set(pending);
  }

  async consume(state: string): Promise<PendingAuthorization | null> {
    const ref = this.db.collection(PENDING_COLLECTION).doc(state);
    const doc = await ref.get();
    if (!doc.exists) return null;
    await ref.delete();
    const found = doc.data() as PendingAuthorization;
    if (Date.now() - found.createdAt > PENDING_AUTHORIZATION_TTL_MS) return null;
    return found;
  }
}
