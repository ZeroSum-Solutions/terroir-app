import { getOperation } from "./operation-http";

/** Whether the caller's own entry with one operation key is recorded. Read only. */
export async function GET(request: Request): Promise<Response> {
  return getOperation(request);
}
