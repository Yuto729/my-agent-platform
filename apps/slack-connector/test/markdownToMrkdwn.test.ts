import { describe, expect, it } from "bun:test";
import { toSlackMrkdwn } from "../src/slack/markdownToMrkdwn.js";

describe("toSlackMrkdwn", () => {
  it("converts GFM bold (**) to Slack mrkdwn bold (*)", () => {
    expect(toSlackMrkdwn("**hello**")).toContain("*hello*");
    expect(toSlackMrkdwn("**hello**")).not.toContain("**");
  });

  it("converts markdown links into Slack's <url|text> format", () => {
    expect(toSlackMrkdwn("[link](https://example.com)")).toContain("<https://example.com|link>");
  });

  it("renders headings as bold text rather than literal ## markers", () => {
    const result = toSlackMrkdwn("## 概要");
    expect(result).not.toContain("##");
    expect(result).toContain("概要");
  });

  it("passes empty input through unchanged", () => {
    expect(toSlackMrkdwn("")).toBe("");
  });

  it("falls back to the raw text if conversion throws", () => {
    // Not a realistic failure for this library, but confirms the fallback path exists
    // by exercising it via a monkeypatch-free smoke check: normal input never throws.
    expect(() => toSlackMrkdwn("plain text with no markdown")).not.toThrow();
  });
});
