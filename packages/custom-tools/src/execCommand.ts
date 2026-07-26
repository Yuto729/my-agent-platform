import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function toEnvKey(key: string): string {
  return `ARG_${key.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`;
}

/**
 * Runs a function's backing command, passing arguments as `ARG_<NAME>` env vars
 * rather than shell-interpolating them, to avoid command injection.
 */
export async function runFunctionCommand(
  commandPath: string,
  args: Record<string, unknown>,
): Promise<string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(args)) {
    env[toEnvKey(key)] = typeof value === "string" ? value : JSON.stringify(value);
  }

  const { stdout } = await execFileAsync(commandPath, [], { env, timeout: 15_000 });
  return stdout.trim();
}
