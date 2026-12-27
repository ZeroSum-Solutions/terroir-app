import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { MemberCallFailed } from "./member-rpc";

const ASKED = "read_my_follows";
let open = false;

/**
 * Whether the database is ready for people to join. Before migration 0200 it can't close the profile of an account that is
 * deleted, and before 0202 a page left open on a closed profile could save over the next one. So nobody may join until then,
 * and the app may reach a server earlier than those migrations. It is asked without a sign-in for a function that 0202 brings: where that exists the answer is "permission denied" for this very function, and not for
 * the schema or something else. Only that answer opens it, and only that one is remembered. Any other fault is thrown,
 * because an account made meanwhile might be one that can't be closed.
 */
export async function membersMayJoin(): Promise<boolean> {
  if (open) return true;
  const db: ReceivingDb = createStatelessAuthClient();
  const { error } = await db.rpc(ASKED, { p_view: "requests", p_after: null });
  if (error?.code === "PGRST202") return false;
  if (error?.code !== "42501" || !error.message.includes(ASKED)) throw new MemberCallFailed("can't tell whether people may join", { cause: error, nothingDone: true });
  open = true;
  return true;
}
