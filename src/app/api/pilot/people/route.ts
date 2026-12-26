import { commandPeople, readPeople } from "./people-http";

/** People: joining, profile and privacy. Making an account, joining and `view=me` are connected; the rest answers "not ready". */
export async function GET(request: Request): Promise<Response> {
  return readPeople(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandPeople(request);
}
