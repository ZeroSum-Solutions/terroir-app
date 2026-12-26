import { commandPeople } from "./people-http";
import { readPeople } from "./people-reads";

/** People: joining, the profile and finding people. Follows and deleting an account are not connected yet and answer "not ready". */
export async function GET(request: Request): Promise<Response> {
  return readPeople(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandPeople(request);
}
