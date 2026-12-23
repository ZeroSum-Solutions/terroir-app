import { recoveryEndRoute } from "./recovery-end";
import { recoveryRequestRoute } from "./recovery-request";
import { recoveryStatusRoute } from "./recovery-status";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return recoveryStatusRoute(request);
}

export async function DELETE(request: Request) {
  return recoveryEndRoute(request);
}

export async function POST(request: Request) {
  return recoveryRequestRoute(request);
}
