import { describe, expect, it } from "bun:test";
import { parseAgentDirective } from "../src/slack/agentDirective.js";

const KNOWN = ["default", "code-review"];

describe("parseAgentDirective", () => {
  it("extracts a known agent name from the first line and trims the rest as the instruction", () => {
    expect(parseAgentDirective("code-review\nこのPRを見て", KNOWN)).toEqual({
      agentName: "code-review",
      instruction: "このPRを見て",
    });
  });

  it("extracts a known agent name separated by a space", () => {
    expect(parseAgentDirective("code-review このPRを見て", KNOWN)).toEqual({
      agentName: "code-review",
      instruction: "このPRを見て",
    });
  });

  it("treats the whole text as instruction when the first token isn't a known agent name", () => {
    expect(parseAgentDirective("こんにちは、元気?", KNOWN)).toEqual({
      instruction: "こんにちは、元気?",
    });
  });

  it("returns an empty instruction when only the agent name is given", () => {
    expect(parseAgentDirective("code-review", KNOWN)).toEqual({
      agentName: "code-review",
      instruction: "",
    });
  });

  it("handles empty text", () => {
    expect(parseAgentDirective("", KNOWN)).toEqual({ instruction: "" });
  });

  it("extracts a known agent name separated by a full-width space", () => {
    expect(parseAgentDirective("code-review　このPRを見て", KNOWN)).toEqual({
      agentName: "code-review",
      instruction: "このPRを見て",
    });
  });

  it("extracts a known agent name separated by repeated whitespace", () => {
    expect(parseAgentDirective("code-review   このPRを見て", KNOWN)).toEqual({
      agentName: "code-review",
      instruction: "このPRを見て",
    });
  });

  it("extracts a known agent name separated by CRLF", () => {
    expect(parseAgentDirective("code-review\r\nこのPRを見て", KNOWN)).toEqual({
      agentName: "code-review",
      instruction: "このPRを見て",
    });
  });
});
