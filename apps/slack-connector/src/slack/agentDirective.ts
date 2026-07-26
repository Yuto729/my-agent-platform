export interface AgentDirective {
  /** Set only when the message's first token matches a known agent name. */
  agentName?: string;
  instruction: string;
}

/**
 * Parses the `@bot名 <agent-name>\n指示` format: if the first whitespace-delimited
 * token of the (mention-stripped) text matches a known agent name, it's consumed as
 * an explicit agent directive and the rest becomes the instruction. Otherwise the
 * whole text is the instruction and no directive is present. Program logic only —
 * never inferred by the model.
 */
export function parseAgentDirective(
  text: string,
  knownAgentNames: readonly string[],
): AgentDirective {
  const match = text.match(/^(\S+)([\s\S]*)$/);
  const firstToken = match?.[1];
  const rest = match?.[2];

  if (firstToken !== undefined && rest !== undefined && knownAgentNames.includes(firstToken)) {
    return { agentName: firstToken, instruction: rest.trim() };
  }
  return { instruction: text };
}
