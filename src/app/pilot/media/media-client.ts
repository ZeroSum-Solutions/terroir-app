import { z } from "zod";

import {
  matchMediaReceipt, MEDIA_MAX_BYTES, MEDIA_REFUSALS, MEDIA_RIGHTS_VERSION,
  type UploadReceipt, type UploadRequest,
} from "@/domains/pilot/media/port";

/** What became of one try. After `again`, the same request can be sent once more: the server stores a photo only once. */
export type UploadOutcome = { state: "stored"; receipt: UploadReceipt } | { state: "failed"; message: string; again: boolean };

const failed = (message: string, again: boolean): UploadOutcome => ({ state: "failed", message, again });
const UNCONFIRMED = failed(MEDIA_REFUSALS.MEDIA_UNCONFIRMED.message, true);
/** 10 MB over a weak phone connection takes minutes. After this long nothing more is coming. */
export const UPLOAD_PATIENCE_MS = 5 * 60_000;
const refusalSchema = z.object({ message: z.string().min(1) });

/** Why this file can't be sent, or null. The web server cuts a longer request without saying so, so the page must ask first. */
export function fileProblem(file: File): string | null {
  if (file.size > MEDIA_MAX_BYTES) return MEDIA_REFUSALS.MEDIA_FILE_TOO_LARGE.message;
  return file.size === 0 ? MEDIA_REFUSALS.MEDIA_FILE_DAMAGED.message : null;
}

/** The request for one chosen file. It names the file by its digest, so a retry is known as the same photo. Throws when the file can't be read. */
export async function uploadRequest(accountId: string, file: File, rights: UploadRequest["command"]["rights"]): Promise<UploadRequest> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const sourceSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    version: 1, accountId, operationKey: crypto.randomUUID(),
    command: { kind: "upload", sourceSha256, sourceBytes: file.size, rights, rightsVersion: MEDIA_RIGHTS_VERSION },
  };
}

/** Sends one photo: a form with the request as JSON text in `request` and the file in `photo`. `stop` ends the wait, not what the server does. */
export async function sendPhoto(request: UploadRequest, file: File, stop: AbortController): Promise<UploadOutcome> {
  const form = new FormData();
  form.set("request", JSON.stringify(request));
  form.set("photo", file);
  const patience = setTimeout(() => stop.abort(), UPLOAD_PATIENCE_MS);
  try {
    const response = await fetch("/api/pilot/media", { method: "POST", credentials: "same-origin", body: form, signal: stop.signal });
    const answer: unknown = await response.json();
    if (response.ok) {
      const receipt = matchMediaReceipt(request, answer);
      return receipt ? { state: "stored", receipt } : UNCONFIRMED;
    }
    const refusal = refusalSchema.safeParse(answer);
    // A busy server or a used-up allowance passes, and a person can sign in again or answer what is missing. A refused file stays refused.
    return refusal.success ? failed(refusal.data.message, response.status >= 500 || [401, 403, 408, 429].includes(response.status)) : UNCONFIRMED;
  } catch {
    return UNCONFIRMED;
  } finally {
    clearTimeout(patience);
  }
}
