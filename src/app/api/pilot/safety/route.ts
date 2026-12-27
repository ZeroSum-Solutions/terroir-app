import { commandSafety } from "./safety-http";
import { readSafety } from "./safety-reads";

/** Safety: blocks, mutes and reports, what a person may read about their own, and the desk where moderators decide. */
export async function GET(request: Request): Promise<Response> {
  return readSafety(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandSafety(request);
}
