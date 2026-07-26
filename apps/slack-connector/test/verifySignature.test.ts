import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { verifySlackSignature } from "../src/slack/verifySignature.js";

function sign(secret: string, timestamp: string, body: string): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

describe("verifySlackSignature", () => {
  const secret = "test-signing-secret";
  const body = JSON.stringify({ hello: "world" });

  it("accepts a correctly signed, fresh request", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(secret, timestamp, body);
    expect(verifySlackSignature({ signingSecret: secret, timestamp, body, signature })).toBe(true);
  });

  it("rejects a wrong signature", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    expect(
      verifySlackSignature({ signingSecret: secret, timestamp, body, signature: "v0=deadbeef" }),
    ).toBe(false);
  });

  it("rejects a stale timestamp (replay protection)", () => {
    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 60 * 10);
    const signature = sign(secret, staleTimestamp, body);
    expect(
      verifySlackSignature({ signingSecret: secret, timestamp: staleTimestamp, body, signature }),
    ).toBe(false);
  });

  it("rejects when signature length differs", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    expect(
      verifySlackSignature({ signingSecret: secret, timestamp, body, signature: "v0=short" }),
    ).toBe(false);
  });
});
