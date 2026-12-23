import type { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable } from "@/adapters/pilot/setup/onboarding";
import { isListRefusal, type ListRefusalCode } from "@/domains/pilot/list/contract";

/** A refusal the database raised on purpose; the route answers its status and plain message. */
export class ListRefusal extends Error {
  constructor(readonly code: ListRefusalCode) {
    super(code);
    this.name = "ListRefusal";
  }
}

// Busy answers of the shared grant gate and of row locks. Every write here is keyed, so it is safe to send again.
const RETRYABLE = new Set(["40001", "40P01", "55P03"]);
const ATTEMPTS = 4;
type Answer = { data: unknown; error: { code?: string | null; message?: string | null } | null };
export type ListRpcOptions = { pause?: (attempt: number) => Promise<void> };
const defaultPause = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, 40 * attempt + Math.floor(Math.random() * 40)));

export async function callList<T>(client: ReceivingDb, name: string, args: Record<string, unknown>, schema: z.ZodType<T>, options: ListRpcOptions = {}): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    let answer: Answer;
    try {
      answer = await client.rpc(name, args);
    } catch (cause) {
      throw new SetupUnavailable(false, { cause });
    }
    if (!answer.error) {
      const parsed = schema.safeParse(answer.data);
      if (!parsed.success) throw new SetupUnavailable(false, { cause: parsed.error });
      return parsed.data;
    }
    const message = (answer.error.message ?? "").trim();
    if (RETRYABLE.has(answer.error.code ?? "")) {
      if (attempt >= ATTEMPTS) throw new SetupUnavailable(true, { cause: answer.error });
      await (options.pause ?? defaultPause)(attempt);
      continue;
    }
    if (isListRefusal(message)) throw new ListRefusal(message);
    throw new SetupUnavailable(false, { cause: answer.error });
  }
}
