import type { z } from "zod";

import { isPeopleRefusal, type PeopleResult } from "@/domains/pilot/people/port";
import { isSafetyRefusal } from "@/domains/pilot/safety/port";

type RpcError = { code?: string | null; message?: string | null };
export type MemberRpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError | null }>;

/** No usable answer: the database was busy or out of reach, or what it said has the wrong shape. */
export class MemberCallFailed extends Error {
  /** True when it is certain that nothing was changed. Without it, a command may have been done. */
  readonly nothingDone: boolean;
  constructor(message: string, { cause, nothingDone = false }: { cause?: unknown; nothingDone?: boolean } = {}) {
    super(message, { cause });
    this.name = "MemberCallFailed";
    this.nothingDone = nothingDone;
  }
}

/** The grant gate (0164) and two commands that met. The database undid the whole call, so it can be sent again as it was. */
const BUSY = new Set(["40001", "40P01", "55P03"]);
const ATTEMPTS = 4;
export const pause = (millis: number) => new Promise<void>((resolve) => setTimeout(resolve, millis));

/**
 * One call. A code that People or Safety names is an answer for the person: the database raises it as the message. Any lane's
 * command can get those two, and `isLaneRefusal` knows the lane's own. Anything else is thrown, because it is a fault and not
 * a refusal.
 */
export async function callMember<T>(
  rpc: MemberRpc, name: string, args: Record<string, unknown>, schema: z.ZodType<T>, isLaneRefusal: (code: string) => boolean = () => false,
): Promise<PeopleResult<T, string>> {
  for (let attempt = 1; ; attempt += 1) {
    const { data, error } = await rpc(name, args);
    if (!error) {
      const answer = schema.safeParse(data);
      if (answer.success) return { ok: true, value: answer.data };
      throw new MemberCallFailed("answer has the wrong shape", { cause: answer.error });
    }
    if (BUSY.has(error.code ?? "")) {
      if (attempt === ATTEMPTS) throw new MemberCallFailed("busy", { cause: error, nothingDone: true });
      await pause(40 * attempt + Math.floor(Math.random() * 40));
      continue;
    }
    const code = (error.message ?? "").trim();
    if (isPeopleRefusal(code) || isSafetyRefusal(code) || isLaneRefusal(code)) return { ok: false, code };
    throw new MemberCallFailed("call failed", { cause: error });
  }
}
