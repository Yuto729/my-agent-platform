import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_TIMESTAMP_AGE_SECONDS = 60 * 5;

export interface VerifySlackSignatureParams {
  signingSecret: string;
  timestamp: string;
  body: string;
  signature: string;
}

/** Implements Slack's request signature verification: https://api.slack.com/authentication/verifying-requests-from-slack */
export function verifySlackSignature(params: VerifySlackSignatureParams): boolean {
  const { signingSecret, timestamp, body, signature } = params;
  if (!timestamp || !signature) return false;

  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (Number.isNaN(ageSeconds) || ageSeconds > MAX_TIMESTAMP_AGE_SECONDS) return false;

  const base = `v0:${timestamp}:${body}`;
  const expected = `v0=${createHmac("sha256", signingSecret).update(base).digest("hex")}`;

  const expectedBuf = Buffer.from(expected);
  const actualBuf = Buffer.from(signature);
  if (expectedBuf.length !== actualBuf.length) return false;

  return timingSafeEqual(expectedBuf, actualBuf);
}
