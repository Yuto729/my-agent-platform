export interface OAuthTokenRecord {
  providerId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  /** The client used to obtain this token; reused (not re-registered) on refresh, since a
   *  refresh_token is bound to the client that requested it. */
  clientId: string;
  clientSecret?: string;
  updatedAt: number;
}

export type OAuthTokenSave = Omit<OAuthTokenRecord, "providerId" | "updatedAt">;

export interface OAuthTokenStore {
  get(providerId: string): Promise<OAuthTokenRecord | null>;
  save(providerId: string, record: OAuthTokenSave): Promise<OAuthTokenRecord>;
}

export interface PendingAuthorization {
  /** Opaque, single-use, server-generated. The only thing the OAuth `state` param carries. */
  state: string;
  providerId: string;
  sessionId: string;
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  createdAt: number;
}

export interface PendingAuthorizationStore {
  save(pending: PendingAuthorization): Promise<void>;
  /** Looks up and deletes in one step, so a given `state` can only be redeemed once. */
  consume(state: string): Promise<PendingAuthorization | null>;
}

export const PENDING_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
