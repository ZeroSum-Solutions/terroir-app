import { z } from "zod";

import { labelViewSchema, LABEL_REFUSALS, type LabelFound, type LabelView } from "@/domains/pilot/label/port";
import { AGE_RULE, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

const LABEL_API = "/api/pilot/label";

export type Refused = { ok: false; code: string; words: string };
export type Got<T> = { ok: true; value: T } | Refused;

/** The app's own words for a code. Label's stand last, because it words some codes of the others for a page that only reads. */
const WORDS: Readonly<Record<string, { message: string }>> = {
  ...SAFETY_REFUSALS, ...PEOPLE_REFUSALS, ...LABEL_REFUSALS,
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
