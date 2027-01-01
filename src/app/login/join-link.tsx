import Link from "next/link";

import { pause } from "@/lib/pilot/member-rpc";
import { membersMayJoin } from "@/lib/pilot/members-open";
import { linkClassName } from "./auth-ui";

/** The page is not finished loading before this answers, so a database that hangs doesn't get long. */
const WAIT_MS = 2000;

/** For someone without an account. Shown only where the server lets people join. While nobody can tell, signing in goes on without it. */
export async function JoinLink() {
  return await Promise.race([membersMayJoin(), pause(WAIT_MS)]).catch(() => false) ? <p className="flex min-h-11 flex-wrap items-center gap-x-sm text-body-sm">New here? <Link href="/pilot/people/join" className={linkClassName}>Join Terroir</Link></p> : null;
}
