import pino from "pino";

export type Logger = pino.Logger;

export function createLogger(name: string): Logger {
  // Always emit plain JSON to stdout. Cloud Logging parses this natively in production;
  // for local readability, pipe through `pino-pretty` at the shell level instead of
  // wiring pino's worker-thread transport (which is flaky under Bun's module resolution).
  return pino({
    name,
    level: process.env.LOG_LEVEL ?? "info",
  });
}

/**
 * Tool/thinking events are always logged (never sampled), per the platform's
 * observability requirement: they are never surfaced in Slack, only in logs.
 */
export function logToolCall(
  logger: Logger,
  sessionId: string,
  toolName: string,
  input: unknown,
): void {
  logger.info({ event: "tool_call", sessionId, toolName, input }, `tool_call: ${toolName}`);
}

export function logToolResult(
  logger: Logger,
  sessionId: string,
  toolName: string,
  output: unknown,
  isError: boolean,
): void {
  logger.info(
    { event: "tool_result", sessionId, toolName, output, isError },
    `tool_result: ${toolName}`,
  );
}

export function logThinking(logger: Logger, sessionId: string, text: string): void {
  logger.info({ event: "thinking", sessionId, text }, "thinking");
}
