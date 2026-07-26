import { describe, expect, it } from "bun:test";
import { MemorySessionStore } from "../src/memoryStore.js";

describe("MemorySessionStore", () => {
  it("creates a session and finds it by thread", async () => {
    const store = new MemorySessionStore();
    const created = await store.create("C123", "1700000000.000100", "default");

    expect(created.sessionId).toBe("C123:1700000000.000100");
    expect(created.agentName).toBe("default");

    const found = await store.findByThread("C123", "1700000000.000100");
    expect(found?.sessionId).toBe(created.sessionId);
  });

  it("create is idempotent for the same thread (agentName from the first call wins)", async () => {
    const store = new MemorySessionStore();
    const first = await store.create("C1", "1.1", "default");
    const second = await store.create("C1", "1.1", "code-review");
    expect(first.createdAt).toBe(second.createdAt);
    expect(second.agentName).toBe("default");
  });

  it("returns null for an unknown thread", async () => {
    const store = new MemorySessionStore();
    expect(await store.findByThread("C1", "unknown")).toBeNull();
  });

  it("update merges a patch and bumps updatedAt", async () => {
    const store = new MemorySessionStore();
    const created = await store.create("C1", "1.1", "default");
    const updated = await store.update(created.sessionId, { model: "sonnet", effort: "high" });

    expect(updated.model).toBe("sonnet");
    expect(updated.effort).toBe("high");
    expect(updated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
  });

  it("update can override agentName (explicit mid-thread switch)", async () => {
    const store = new MemorySessionStore();
    const created = await store.create("C1", "1.1", "default");
    const updated = await store.update(created.sessionId, { agentName: "code-review" });
    expect(updated.agentName).toBe("code-review");
  });

  it("update throws for an unknown session", async () => {
    const store = new MemorySessionStore();
    await expect(store.update("missing", { model: "haiku" })).rejects.toThrow();
  });
});
