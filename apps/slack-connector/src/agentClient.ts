import type { AgentEvent, SendMessageRequest } from "@my-agent-platform/shared-types";
import { agentEventSchema } from "@my-agent-platform/shared-types";
import { fetchIdToken } from "./googleIdToken.js";

/** Auth header for calling the agent Cloud Run service when it's --no-allow-unauthenticated.
 *  Empty locally, where fetchIdToken() has nothing to return. */
async function authHeaders(baseUrl: string): Promise<Record<string, string>> {
  const token = await fetchIdToken(baseUrl);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Fetches the agent app's known agent names (`GET /v1/agents`), used to recognize `@bot agent-name` directives. */
export async function listAgents(baseUrl: string): Promise<string[]> {
  const res = await fetch(`${baseUrl}/v1/agents`, { headers: await authHeaders(baseUrl) });
  if (!res.ok) {
    throw new Error(`failed to list agents: ${res.status}`);
  }
  const body = (await res.json()) as { agents: string[] };
  return body.agents;
}

/** Minimal SSE client for the agent app's `POST /v1/agents/:agentName/sessions/:id/messages` streaming endpoint. */
export async function* callAgent(
  baseUrl: string,
  agentName: string,
  sessionId: string,
  request: SendMessageRequest,
): AsyncGenerator<AgentEvent> {
  const res = await fetch(
    `${baseUrl}/v1/agents/${encodeURIComponent(agentName)}/sessions/${encodeURIComponent(sessionId)}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeaders(baseUrl)) },
      body: JSON.stringify(request),
    },
  );

  if (!res.ok || !res.body) {
    throw new Error(`agent request failed: ${res.status} ${await res.text().catch(() => "")}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let separatorIndex = buffer.indexOf("\n\n");
    while (separatorIndex !== -1) {
      const rawEvent = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);

      const lines = rawEvent.split("\n");
      const eventLine = lines.find((line) => line.startsWith("event:"));
      const dataLine = lines.find((line) => line.startsWith("data:"));

      // Heartbeats keep the connection alive during long tool calls (see apps/agent);
      // they carry no AgentEvent payload and are not forwarded.
      if (dataLine && eventLine?.slice("event:".length).trim() !== "heartbeat") {
        const json = JSON.parse(dataLine.slice("data:".length).trim());
        yield agentEventSchema.parse(json);
      }
      separatorIndex = buffer.indexOf("\n\n");
    }
  }
}
