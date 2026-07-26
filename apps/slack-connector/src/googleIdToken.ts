const METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/**
 * Fetches a Google-signed ID token scoped to `audience` from the Cloud Run/GCE metadata
 * server, for calling another Cloud Run service that requires authentication (e.g. the
 * agent service deployed with --no-allow-unauthenticated). Returns undefined when the
 * metadata server isn't reachable (local dev, or GOOGLE_CLOUD_PROJECT unset) so callers
 * can treat that as "no auth header needed".
 */
export async function fetchIdToken(audience: string): Promise<string | undefined> {
  if (!process.env.GOOGLE_CLOUD_PROJECT) return undefined;

  try {
    const res = await fetch(`${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(audience)}`, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return undefined;
    return await res.text();
  } catch {
    return undefined;
  }
}
