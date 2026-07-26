import { describe, expect, it } from "bun:test";
import { loadFunctionDefs } from "../src/loadFunctionDefs.js";

describe("loadFunctionDefs", () => {
  it("loads functions.yaml and resolves command paths to absolute", () => {
    const defs = loadFunctionDefs(new URL("../functions.yaml", import.meta.url).pathname);

    expect(defs.length).toBeGreaterThan(0);
    const getTime = defs.find((d) => d.name === "get_current_time");
    expect(getTime).toBeDefined();
    expect(getTime?.command.startsWith("/")).toBe(true);
    expect(getTime?.command.endsWith("bin/get_current_time.sh")).toBe(true);
  });
});
