import { RECOVERY_REFUSALS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";

export type RecoveryAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; code: RecoveryRefusal };

const RECOVERY_API = "/api/pilot/session/recovery";

/** Whether a reset is open in this browser, for a refreshed page. Null when that could not be read. */
export async function readRecovery(): Promise<{ ready: boolean; email: string } | null> {
  try {
    const response = await fetch(RECOVERY_API, { credentials: "same-origin", cache: "no-store", redirect: "error" });
    const body: unknown = await response.json();
    if (!response.ok || !body || typeof body !== "object" || !("ready" in body) || typeof body.ready !== "boolean") return null;
    return { ready: body.ready, email: "email" in body && typeof body.email === "string" ? body.email : "" };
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
      ? body.code as RecoveryRefusal : unclear;
    return { ok: false, code };
  } catch {
    return { ok: false, code: unclear };
  }
}
