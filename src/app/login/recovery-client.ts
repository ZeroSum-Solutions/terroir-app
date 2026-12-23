import { RECOVERY_REFUSALS, RECOVERY_SECONDS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";

export type RecoveryAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; code: RecoveryRefusal };

const RECOVERY_API = "/api/pilot/session/recovery";

/** Whether a reset is open in this browser, for a refreshed page. Null when that could not be read. */
export async function readRecovery(): Promise<{ ready: boolean; email: string; secondsLeft: number } | null> {
  try {
    const response = await fetch(RECOVERY_API, { credentials: "same-origin", cache: "no-store", redirect: "error" });
    const body: unknown = await response.json();
    if (!response.ok || !body || typeof body !== "object" || !("ready" in body) || typeof body.ready !== "boolean") return null;
    return {
      ready: body.ready,
      email: "email" in body && typeof body.email === "string" ? body.email : "",
      secondsLeft: "secondsLeft" in body && typeof body.secondsLeft === "number" ? body.secondsLeft : RECOVERY_SECONDS,
    };
  } catch {
    return null;
  }
}

/** Posts one recovery step. Anything but a clear yes or a listed refusal is `unclear`. */
export async function postRecovery(step: "" | "/verify" | "/password", payload: Record<string, string>, unclear: RecoveryRefusal = "UNAVAILABLE"): Promise<RecoveryAnswer> {
  try {
    const response = await fetch(`${RECOVERY_API}${step}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      body: JSON.stringify(payload),
    });
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") return { ok: false, code: unclear };
    if (response.ok) return { ok: true, body: { ...body } };
    const code = "code" in body && typeof body.code === "string" && Object.hasOwn(RECOVERY_REFUSALS, body.code)
      ? body.code as RecoveryRefusal : null;
    // The proxy refuses a request from elsewhere before it reaches a route, in these words and without a code.
    const stopped = response.status === 403 && "message" in body && body.message === RECOVERY_REFUSALS.NOT_ALLOWED.message;
    return { ok: false, code: code ?? (stopped ? "NOT_ALLOWED" : unclear) };
  } catch {
    return { ok: false, code: unclear };
  }
}

/**
 * Leaves the open reset. "closed": it is over. "let-go": this browser no longer holds it, but Auth did not confirm the
 * end. "unknown": it may still be open here.
 */
export async function closeRecovery(): Promise<"closed" | "let-go" | "unknown"> {
  try {
    const response = await fetch(RECOVERY_API, { method: "DELETE", credentials: "same-origin", cache: "no-store", redirect: "error", keepalive: true });
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") return "unknown";
    if (response.ok) return "closed" in body && body.closed === true ? "closed" : "unknown";
    return "code" in body && body.code === "RESET_NOT_ENDED" ? "let-go" : "unknown";
  } catch {
    return "unknown";
  }
}
