import {
  FUNCTIONS_YAML_PATH,
  buildCustomToolsServer,
  filterFunctionDefsByAllowlist,
  loadFunctionDefs,
} from "@my-agent-platform/custom-tools";
import type { Logger } from "@my-agent-platform/logger";
import { logToolCall, logToolResult } from "@my-agent-platform/logger";
import type { AgentConfig } from "@my-agent-platform/shared-types";

export function buildAgentCustomToolsServer(
  config: AgentConfig,
  logger: Logger,
  sessionId: string,
) {
  const allDefs = loadFunctionDefs(FUNCTIONS_YAML_PATH);
  const allowedDefs = filterFunctionDefsByAllowlist(allDefs, config.tools.allow);

  return buildCustomToolsServer(allowedDefs, {
    onCall: (toolName, input) => logToolCall(logger, sessionId, toolName, input),
    onResult: (toolName, output, isError) =>
      logToolResult(logger, sessionId, toolName, output, isError),
  });
}
