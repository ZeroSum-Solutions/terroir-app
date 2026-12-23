import { accountResponse } from "./account-http";

/** Who is signed in: the account's id and email. */
export async function GET(): Promise<Response> {
  return accountResponse();
}
