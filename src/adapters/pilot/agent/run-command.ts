import type { AgentAppClient } from "./app-client";
import { AgentClientError } from "./app-client";
import type { AgentResult, ReadCommand } from "./read-commands";

/** Validates the input, makes the one GET the command names and projects the answer. */
export async function runReadCommand(
  command: ReadCommand, rawInput: unknown, client: AgentAppClient,
): Promise<AgentResult> {
  const parsed = command.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return { kind: "error", status: 400, message: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  // The union of command types narrows to one entry at runtime; the cast keeps
  // the request and interpret calls paired with the input they were parsed for.
  const input = parsed.data as never;
  try {
    const response = await client.get(command.request(input));
    return command.interpret(response.status, response.body, input);
  } catch (error) {
    if (error instanceof AgentClientError) return { kind: "error", status: 502, message: error.message };
    return { kind: "error", status: 503, message: "The local Terroir app did not answer. Is it running on 127.0.0.1:3140?" };
  }
}
