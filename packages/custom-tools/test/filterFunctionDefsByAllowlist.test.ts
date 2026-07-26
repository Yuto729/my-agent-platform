import { describe, expect, it } from "bun:test";
import { filterFunctionDefsByAllowlist } from "../src/buildCustomToolsServer.js";

const defs = [
  {
    name: "get_current_time",
    description: "",
    command: "",
    parameters: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "send_slack_dm",
    description: "",
    command: "",
    parameters: { type: "object" as const, properties: {}, required: [] },
  },
];

describe("filterFunctionDefsByAllowlist", () => {
  it("keeps only functions referenced in the mcp__custom-tools__ allowlist", () => {
    const filtered = filterFunctionDefsByAllowlist(defs, [
      "Bash",
      "mcp__custom-tools__get_current_time",
    ]);
    expect(filtered.map((d) => d.name)).toEqual(["get_current_time"]);
  });

  it("returns an empty array when nothing is allowed", () => {
    expect(filterFunctionDefsByAllowlist(defs, ["Bash"])).toEqual([]);
  });
});
