import { postPlacesBatch } from "./handler";

export async function POST(request: Request): Promise<Response> {
  return postPlacesBatch(request);
}
