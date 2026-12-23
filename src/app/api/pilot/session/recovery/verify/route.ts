import { recoveryVerifyRoute } from "../recovery-verify";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return recoveryVerifyRoute(request);
}
