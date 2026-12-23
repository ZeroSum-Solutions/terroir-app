import { recoveryRequestRoute } from "./recovery-request";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return recoveryRequestRoute(request);
}
