import { commandSafety } from "./safety-http";
import { readSafety } from "./safety-reads";

/** Safety: blocks, mutes and reports. A person's own reports and notices, and the moderation desk, are not connected yet and answer "not ready". */
export async function GET(request: Request): Promise<Response> {
  return readSafety(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandSafety(request);
}
