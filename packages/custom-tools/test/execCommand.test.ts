import { describe, expect, it } from "bun:test";
import { runFunctionCommand } from "../src/execCommand.js";

describe("runFunctionCommand", () => {
  it("runs the get_current_time.sh script and passes args as ARG_ env vars", async () => {
    const scriptPath = new URL("../bin/get_current_time.sh", import.meta.url).pathname;
    const output = await runFunctionCommand(scriptPath, { timezone: "UTC" });
    expect(output).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  });
});
