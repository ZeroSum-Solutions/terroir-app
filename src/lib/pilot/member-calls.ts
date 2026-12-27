import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import type { MemberRpc } from "./member-rpc";

/** Calls as the owner of this token, whom Auth has just named. The request's cookie is not looked at again. */
export function callsAs(accessToken: string): MemberRpc {
  const client: ReceivingDb = createStatelessAuthClient();
  return (name, args) => client.rpc(name, args).setHeader("Authorization", `Bearer ${accessToken}`);
}
/** Calls with the client's own key. */
export const callsWith = (client: ReceivingDb): MemberRpc => (name, args) => client.rpc(name, args);
