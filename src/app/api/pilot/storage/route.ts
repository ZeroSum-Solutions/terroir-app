import { commandStorage, readStorage } from "./storage-http";

/** Storage: a person's own racks, fridges and bins, and which bottle is in which slot. */
export async function GET(request: Request): Promise<Response> {
  return readStorage(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandStorage(request);
}
