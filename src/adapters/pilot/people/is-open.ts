import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";

let open = false;

/**
 * Whether the database is ready for people to join. Before migration 0200 it can't close the profile of an account that is
 * deleted, so nobody may join it, and the app may reach a server earlier than that migration. It is asked without a sign-in
 * for a function that 0200 brings: where that exists the answer is "permission denied". Only that answer is remembered.
 * Any other fault is left to the call that follows, which says what is wrong.
 */
export async function peopleIsOpen(): Promise<boolean> {
  if (open) return true;
  const db: ReceivingDb = createStatelessAuthClient();
  const { error } = await db.rpc("read_member_records");
  open = error?.code === "42501";
  return error?.code !== "PGRST202";
}
