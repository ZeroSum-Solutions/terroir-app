import { recoveryPasswordRoute } from "../recovery-password";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return recoveryPasswordRoute(request);
}
