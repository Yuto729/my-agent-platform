import { afterEach, describe, expect, it } from "bun:test";
import { fetchIdToken } from "../src/googleIdToken.js";

describe("fetchIdToken", () => {
  const originalProject = process.env.GOOGLE_CLOUD_PROJECT;

  afterEach(() => {
    if (originalProject === undefined) {
      // biome-ignore lint/performance/noDelete: `= undefined` would set the string "undefined", not unset the var
      delete process.env.GOOGLE_CLOUD_PROJECT;
    } else {
      process.env.GOOGLE_CLOUD_PROJECT = originalProject;
    }
  });

  it("returns undefined locally when GOOGLE_CLOUD_PROJECT is unset (no metadata server call attempted)", async () => {
    // biome-ignore lint/performance/noDelete: `= undefined` would set the string "undefined", not unset the var
    delete process.env.GOOGLE_CLOUD_PROJECT;
    expect(await fetchIdToken("https://agent-example.run.app")).toBeUndefined();
  });

  it("returns undefined if the metadata server is unreachable even when GOOGLE_CLOUD_PROJECT is set", async () => {
    process.env.GOOGLE_CLOUD_PROJECT = "my-agent-platform-bot";
    // Off-GCP, metadata.google.internal won't resolve/connect — should fail closed, not throw.
    expect(await fetchIdToken("https://agent-example.run.app")).toBeUndefined();
  });
});
