import { RECOVERY_REFUSALS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";

export type RecoveryAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; code: RecoveryRefusal };

const RECOVERY_API = "/api/pilot/session/recovery";

const TIMEOUT_MS = 30_000;

/** Posts one recovery step. No answer in time, and anything but a clear yes or a listed refusal is `unclear`. */
export async function postRecovery(step: "" | "/password", payload: Record<string, string>, unclear: RecoveryRefusal = "UNAVAILABLE"): Promise<RecoveryAnswer> {
  try {
    const response = await fetch(`${RECOVERY_API}${step}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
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
