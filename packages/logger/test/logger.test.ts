import { describe, expect, it } from "bun:test";
import { createLogger, logThinking, logToolCall, logToolResult } from "../src/index.js";

describe("logger", () => {
  it("creates a logger and logs tool/thinking events without throwing", () => {
    const logger = createLogger("test");
    expect(() => logToolCall(logger, "session-1", "web_search", { q: "hi" })).not.toThrow();
    expect(() =>
      logToolResult(logger, "session-1", "web_search", { ok: true }, false),
    ).not.toThrow();
    expect(() => logThinking(logger, "session-1", "considering options")).not.toThrow();
  });
});
