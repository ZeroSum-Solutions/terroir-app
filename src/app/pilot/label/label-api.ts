import { z } from "zod";

import { labelViewSchema, labelWordsSchema, LABEL_REFUSALS, type LabelFound, type LabelPhoto, type LabelView } from "@/domains/pilot/label/port";
import { MEDIA_MAX_BYTES, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { AGE_RULE, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

const LABEL_API = "/api/pilot/label";
/** A slow phone needs minutes for 10 MB. After that the photo is still written again and read. Then nothing more is coming. */
const PHOTO_PATIENCE_MS = 6 * 60_000;

export type Refused = { ok: false; code: string; words: string };
export type Got<T> = { ok: true; value: T } | Refused;

/** The app's own words for a code. Label's stand last, because it words some codes of the others for a page that only reads. */
const WORDS: Readonly<Record<string, { message: string }>> = {
  ...SAFETY_REFUSALS, ...PEOPLE_REFUSALS, ...MEDIA_REFUSALS, ...LABEL_REFUSALS,
  [AGE_NEEDED]: { message: `Confirm that you are ${AGE_RULE.minimumAge} or older to see this.` },
  not_ready: { message: "This part of Terroir is not ready yet." },
};
const refusalSchema = z.object({ code: z.string() });
async function refusedBy(response: Response, otherwise: string): Promise<Refused> {
  const code = refusalSchema.safeParse(await response.json().catch(() => null)).data?.code ?? "";
  return Object.hasOwn(WORDS, code) ? { ok: false, code, words: WORDS[code].message } : { ok: false, code: "no_answer", words: otherwise };
}

const NOT_LOADED = "We couldn’t load this. Check the connection, then try again.";
/** Who is here and whether photos can be read. With words also the wines they could mean. Never throws, except for the caller's own stop. */
export async function readLabel(words: null, signal: AbortSignal): Promise<Got<LabelView>>;
export async function readLabel(words: string, signal: AbortSignal): Promise<Got<LabelView & { found: LabelFound }>>;
export async function readLabel(words: string | null, signal: AbortSignal): Promise<Got<LabelView>> {
  try {
    const response = await readFetch(words === null ? LABEL_API : `${LABEL_API}?${new URLSearchParams({ words })}`, { cache: "no-store", signal });
    if (!response.ok) return await refusedBy(response, NOT_LOADED);
    const value = labelViewSchema.parse(await response.json());
    return (value.found === null) === (words === null) ? { ok: true, value } : { ok: false, code: "no_answer", words: NOT_LOADED };
  } catch {
    signal.throwIfAborted();
    return { ok: false, code: "no_answer", words: NOT_LOADED };
  }
}

/** Why this file can't be sent, or null. The web server cuts a longer request without saying so, so the page must ask first. */
export function photoProblem(file: File): string | null {
  if (file.size > MEDIA_MAX_BYTES) return MEDIA_REFUSALS.MEDIA_FILE_TOO_LARGE.message;
  return file.size === 0 ? MEDIA_REFUSALS.MEDIA_FILE_NOT_PHOTO.message : null;
}

const NOT_READ = "We didn’t get an answer for this photo. Try again, or type the name.";
/** Has one photo read. It goes without its file name. Never throws, except for the caller's own `stop`, which the time limit uses too. */
export async function sendLabelPhoto(accountId: string, photo: File, stop: AbortController): Promise<Got<string>> {
  let late = false;
  const patience = setTimeout(() => {
    late = true;
    stop.abort();
  }, PHOTO_PATIENCE_MS);
  try {
    const form = new FormData();
    form.set("request", JSON.stringify({ version: 1, accountId } satisfies LabelPhoto));
    form.set("photo", new File([photo], "photo", { type: photo.type }));
    const response = await fetch(LABEL_API, { method: "POST", cache: "no-store", redirect: "error", body: form, signal: stop.signal });
    return response.ok ? { ok: true, value: labelWordsSchema.parse(await response.json()).words } : await refusedBy(response, NOT_READ);
  } catch {
    if (!late) stop.signal.throwIfAborted();
    return { ok: false, code: "no_answer", words: NOT_READ };
  } finally {
    clearTimeout(patience);
  }
}
