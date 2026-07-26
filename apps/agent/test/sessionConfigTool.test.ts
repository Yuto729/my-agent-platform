import { describe, expect, it } from "bun:test";
import {
  SESSION_CONFIG_SERVER_NAME,
  SESSION_CONFIG_TOOL_ALLOW_ENTRY,
  buildSessionConfigServer,
} from "../src/sessionConfigTool.js";

describe("buildSessionConfigServer", () => {
  it("builds an in-process MCP server named session-config", () => {
    const server = buildSessionConfigServer();
    expect(server.name).toBe(SESSION_CONFIG_SERVER_NAME);
    expect(server.type).toBe("sdk");
  });

  it("exposes the exact tools.allow entry needed to enable it in agent.yaml", () => {
    expect(SESSION_CONFIG_TOOL_ALLOW_ENTRY).toBe("mcp__session-config__update_session_config");
  });
});
