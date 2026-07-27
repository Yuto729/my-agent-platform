import { describe, expect, it } from "bun:test";
import { MemoryOAuthTokenStore, MemoryPendingAuthorizationStore } from "../src/memoryStore.js";

describe("MemoryOAuthTokenStore", () => {
  it("returns null for a provider with no saved token", async () => {
    const store = new MemoryOAuthTokenStore();
    expect(await store.get("readwise")).toBeNull();
  });

  it("saves and retrieves a token record", async () => {
    const store = new MemoryOAuthTokenStore();
    const saved = await store.save("readwise", {
      accessToken: "at-1",
      refreshToken: "rt-1",
      clientId: "client-1",
    });
    expect(saved.providerId).toBe("readwise");
    expect(await store.get("readwise")).toEqual(saved);
  });

  it("overwrites the previous record for the same provider", async () => {
    const store = new MemoryOAuthTokenStore();
    await store.save("readwise", { accessToken: "at-1", clientId: "client-1" });
    await store.save("readwise", { accessToken: "at-2", clientId: "client-1" });
    expect((await store.get("readwise"))?.accessToken).toBe("at-2");
  });
});

describe("MemoryPendingAuthorizationStore", () => {
  const basePending = {
    state: "state-1",
    providerId: "readwise",
    sessionId: "C1:1.1",
    codeVerifier: "verifier",
    clientId: "client-1",
    redirectUri: "https://example.com/oauth/readwise/callback",
    createdAt: Date.now(),
  };

  it("consume returns the saved record and deletes it", async () => {
    const store = new MemoryPendingAuthorizationStore();
    await store.save(basePending);

    const consumed = await store.consume("state-1");
    expect(consumed).toEqual(basePending);
    expect(await store.consume("state-1")).toBeNull();
  });

  it("consume returns null for an unknown state", async () => {
    const store = new MemoryPendingAuthorizationStore();
    expect(await store.consume("unknown")).toBeNull();
  });

  it("consume returns null for an expired pending authorization", async () => {
    const store = new MemoryPendingAuthorizationStore();
    await store.save({ ...basePending, createdAt: Date.now() - 11 * 60 * 1000 });
    expect(await store.consume("state-1")).toBeNull();
  });
});
