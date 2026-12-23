import { RECOVERY_REFUSALS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";

export type RecoveryAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; code: RecoveryRefusal };

const RECOVERY_API = "/api/pilot/session/recovery";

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
      ? body.code as RecoveryRefusal : unclear;
    return { ok: false, code };
  } catch {
    return { ok: false, code: unclear };
  }
}
