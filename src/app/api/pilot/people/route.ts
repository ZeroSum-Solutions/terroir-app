import { commandPeople } from "./people-http";
import { readPeople } from "./people-reads";

/** People: joining, the profile, finding people, follows and leaving. */
export async function GET(request: Request): Promise<Response> {
  return readPeople(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandPeople(request);
}
