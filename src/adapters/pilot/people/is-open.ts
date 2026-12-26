import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { PeopleUnavailable } from "./people-rpc";

const ASKED = "read_member_records";
let open = false;

/**
 * Whether the database is ready for people to join. Before migration 0200 it can't close the profile of an account that is
 * deleted, so nobody may join it, and the app may reach a server earlier than that migration. It is asked without a sign-in
 * for a function that 0200 brings: where that exists the answer is "permission denied" for this very function, and not for
 * the schema or something else. Only that answer opens it, and only that one is remembered. Any other fault is thrown,
 * because an account made meanwhile might be one that can't be closed.
 */
export async function peopleIsOpen(): Promise<boolean> {
  if (open) return true;
  const db: ReceivingDb = createStatelessAuthClient();
  const { error } = await db.rpc(ASKED);
  if (error?.code === "PGRST202") return false;
  if (error?.code !== "42501" || !error.message.includes(ASKED)) throw new PeopleUnavailable("can't tell whether people may join", { cause: error, nothingDone: true });
  open = true;
  return true;
}
