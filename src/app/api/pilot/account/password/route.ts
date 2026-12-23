import { changePasswordResponse } from "../account-http";

/** Changes the signed-in person's own password, then signs out their other devices. */
export async function POST(request: Request): Promise<Response> {
  return changePasswordResponse(request);
}
