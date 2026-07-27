import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFunctionCommand } from "../src/execCommand.js";

const scriptPath = new URL("../bin/clone_repo.sh", import.meta.url).pathname;

describe("clone_repo.sh", () => {
  let fixtureRepo: string;
  let cloneRoot: string;

  beforeAll(() => {
    fixtureRepo = mkdtempSync(join(tmpdir(), "clone-repo-fixture-"));
    execFileSync("git", ["init", "-q", fixtureRepo]);
    execFileSync("git", ["-C", fixtureRepo, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", fixtureRepo, "config", "user.name", "test"]);
    writeFileSync(join(fixtureRepo, "README.md"), "hi\n");
    execFileSync("git", ["-C", fixtureRepo, "add", "README.md"]);
    execFileSync("git", ["-C", fixtureRepo, "commit", "-q", "-m", "init"]);
  });

  afterEach(() => {
    process.env.CLONE_ROOT = undefined;
    process.env.CLONE_REMOTE_URL = undefined;
    if (cloneRoot) rmSync(cloneRoot, { recursive: true, force: true });
  });

  it("clones into CLONE_ROOT/<repo> using the CLONE_REMOTE_URL test override", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;
    process.env.CLONE_REMOTE_URL = fixtureRepo;

    const output = await runFunctionCommand(scriptPath, { repo: "octocat/hello-world" });

    expect(output).toBe(`cloned to ${cloneRoot}/octocat/hello-world`);
  });

  it("is idempotent: a second call for the same repo reports already cloned", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;
    process.env.CLONE_REMOTE_URL = fixtureRepo;

    await runFunctionCommand(scriptPath, { repo: "octocat/hello-world" });
    const output = await runFunctionCommand(scriptPath, { repo: "octocat/hello-world" });

    expect(output).toBe(`already cloned at ${cloneRoot}/octocat/hello-world`);
  });

  it("rejects a repo argument that is not owner/name", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;

    await expect(runFunctionCommand(scriptPath, { repo: "not-valid!!" })).rejects.toThrow();
  });

  it("fails with a clear error when GITHUB_TOKEN is unset and no test override is given", async () => {
    cloneRoot = mkdtempSync(join(tmpdir(), "clone-repo-dest-"));
    process.env.CLONE_ROOT = cloneRoot;
    const previousToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = undefined;

    try {
      await expect(
        runFunctionCommand(scriptPath, { repo: "octocat/hello-world" }),
      ).rejects.toThrow();
    } finally {
      if (previousToken !== undefined) process.env.GITHUB_TOKEN = previousToken;
    }
  });
});
