import { answerMediaCommand, answerMediaRead } from "./media-http";

/** Media: photo upload and deletion, a person's own photos, and one picture after an access check. */
export async function GET(request: Request): Promise<Response> {
  return answerMediaRead(request);
}

export async function POST(request: Request): Promise<Response> {
  return answerMediaCommand(request);
}
