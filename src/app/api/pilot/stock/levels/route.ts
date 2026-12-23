import { GET as readLevels, POST as saveLevel } from "./handler";

/** How many sealed packages of each wine to keep at least, at one venue. */
export async function GET(request: Request): Promise<Response> {
  return readLevels(request);
}

/** Sets or clears one wine's level. Advice only: it changes no stock. */
export async function POST(request: Request): Promise<Response> {
  return saveLevel(request);
}
