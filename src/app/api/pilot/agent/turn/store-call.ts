import { ConversationStoreFault } from "@/adapters/agents/conversation-store";

import { STORE_LIMIT_MS, within } from "./turn-deadline";

/** One conversation-store call that no turn deadline covers. One that hangs is a fault like any other. */
export const stored = <T>(call: () => Promise<T>): Promise<T> => within(STORE_LIMIT_MS, call,
  () => new ConversationStoreFault("timeout", { cause: Object.assign(new Error("timeout"), { name: "TimeoutError" }) }));
