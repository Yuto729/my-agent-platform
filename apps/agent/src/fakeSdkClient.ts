import type { AgentEvent } from "@my-agent-platform/shared-types";
import type { AgentSdkClient, RunParams } from "./sdkClient.js";

/** Test double for AgentSdkClient: yields a fixed event sequence, useful for exercising the HTTP layer without real SDK/network calls. */
export class FakeSdkClient implements AgentSdkClient {
  constructor(
    private readonly events: AgentEvent[],
    public readonly calls: RunParams[] = [],
  ) {}

  async *run(params: RunParams): AsyncGenerator<AgentEvent> {
    this.calls.push(params);
    for (const event of this.events) {
      yield event;
    }
  }
}
