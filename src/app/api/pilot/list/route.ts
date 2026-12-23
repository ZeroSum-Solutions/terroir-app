import { listGet, listPost } from "./list-http";

/** One venue's wine list with its selling prices. */
export async function GET(request: Request): Promise<Response> {
  return listGet(request);
}

/** Replace, remove or put back wines on the list. The database lets only an owner do it. */
export async function POST(request: Request): Promise<Response> {
  return listPost(request);
}
