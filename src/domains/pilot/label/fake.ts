import { MEDIA_MAX_BYTES, type MediaAnswer } from "@/domains/pilot/media/port";
import { actRefusal } from "@/domains/pilot/safety/port";
import { FIND_LIMIT, findTextSchema, MEMBER_ORIGIN, type FoundWine, type WinesAnswer, type WinesRead } from "@/domains/pilot/wines/port";
import { isOneLetterSlip } from "@/domains/wine-knowledge/name-match";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  LABEL_HOURLY_ALLOWANCE, labelPhotoSchema, labelReadingSchema, LABEL_READER_SECONDS, lookupsFor, matchWines, tidyReading,
  type LabelPort, type LabelReader, type LabelReading,
} from "./port";
import { allWordsOf, fitRank, type LabelLookup } from "./rules";

/**
 * The label port in memory, for tests and local screens until the real adapter is connected. It follows the rules that
 * `port.ts` gives the database and the server. It is not a permission boundary, and it is never a production adapter.
 */

/** One account as the People and Safety lanes know it. The fake reads it again on every call, so a test can change it. */
export type FakeAccount = {
  accountId: string;
  turnedOff?: boolean;
  /** True unless a test says otherwise, like the next two. */
  joined?: boolean;
  ageConfirmed?: boolean;
  consented?: boolean;
  suspended?: boolean;
};

export type FakeLabelOptions = {
  accounts: readonly FakeAccount[];
  /** Null: no reader is set up. */
  reader: LabelReader | null;
  /** Wines' `find`. */
  search(lookup: LabelLookup): Promise<WinesAnswer<WinesRead<"find">>>;
  /** Writes the photo again, or says why it can't. */
  prepare(photo: Uint8Array): Promise<MediaAnswer<Uint8Array>>;
  /** How long the reader may take, in milliseconds. */
  patience?: number;
  /** Milliseconds since 1970. */
  now?(): number;
};

type Use = { accountId: string; at: number };
export type FakeLabel = {
  /** The port for one signed-in account, or for a visitor who has passed the age check. */
  as(accountId: string | null): LabelPort;
  /** All that stays of the photos that were read. */
  kept(): Use[];
};

const HOUR = 3_600_000;
const refuse = (refusal: string) => ({ ok: false, refusal }) as const;

export function createFakeLabel(options: FakeLabelOptions): FakeLabel {
  const now = options.now ?? (() => Date.now()); // so a test may replace the clock later
  let uses: Use[] = [];

  /** `start_label_reading`: the first reason why this person may not have a photo read now, or null. A null records the use. */
  function startReading({ accountId, turnedOff, joined, ageConfirmed, consented, suspended }: FakeAccount): string | null {
    if (turnedOff) return "SETUP_ACTOR_DISABLED";
    const recent = uses.filter((use) => use.accountId === accountId && now() - use.at < HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: joined ?? true, ageConfirmed: ageConfirmed ?? true, consented: consented ?? true, suspended: suspended ?? false,
      switchedOn: true, underAllowance: recent.length < LABEL_HOURLY_ALLOWANCE.read_label,
    });
    if (refusal === null) uses = [...uses, { accountId, at: now() }];
    return refusal;
  }

  /** What the reader makes of the photo, or null when it throws, takes too long or answers something else. */
  async function ask(reader: LabelReader, photo: Uint8Array): Promise<LabelReading | null> {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null); // first, or a reader that answers as it is stopped would still be in time
        stop.abort();
      }, options.patience ?? LABEL_READER_SECONDS * 1000);
    });
    try {
      return labelReadingSchema.nullable().parse(await Promise.race([reader(photo, stop.signal), late]));
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function as(accountId: string | null): LabelPort {
    return {
      photos: options.reader !== null,

      async read(request, photo) {
        const account = options.accounts.find((one) => one.accountId === accountId);
        if (!account) return refuse("SETUP_AUTH_REQUIRED");
        if (!options.reader) return refuse("LABEL_READER_OFF");
        const parsed = labelPhotoSchema.safeParse(request);
        if (!parsed.success) return refuse("LABEL_REQUEST_INVALID");
        if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
        if (photo.length === 0) return refuse("MEDIA_FILE_NOT_PHOTO");
        if (photo.length > MEDIA_MAX_BYTES) return refuse("MEDIA_FILE_TOO_LARGE");
        const refusal = startReading(account);
        if (refusal) return refuse(refusal);
        const prepared = await options.prepare(photo);
        if (!prepared.ok) return prepared;
        const reading = await ask(options.reader, prepared.value);
        if (reading === null) return refuse("LABEL_READER_FAILED");
        if (reading.state === "several") return refuse("LABEL_SEVERAL");
        const words = reading.state === "read" ? tidyReading(reading.text) : null;
        return words === null ? refuse("LABEL_UNREADABLE") : { ok: true, value: { version: 1, words } };
      },

      async find(asked) {
        const parsed = findTextSchema.safeParse(asked);
        if (!parsed.success) return refuse("LABEL_REQUEST_INVALID");
        const words = parsed.data;
        const answers = await Promise.all(lookupsFor(words).map((lookup) => options.search(lookup)));
        const refused = answers.find((answer) => !answer.ok);
        if (refused && !refused.ok) return refused;
        const found = answers.flatMap((answer) => (answer.ok ? [answer.value] : []));
        const matches = structuredClone(matchWines(words, found.flatMap(({ wines }) => wines)));
        return { ok: true, value: { words, matches, catalogs: [...new Set(found.flatMap(({ catalogs }) => catalogs))] } };
      },
    };
  }

  return { as, kept: () => structuredClone(uses) };
}

/* ---------------------------------------------------------------- Invented wines and labels, for screens and for counting hits */

const page = (n: number, producer: string, name: string, more: Partial<FoundWine> = {}): FoundWine => ({
  from: "page", wineId: `7e000000-0000-0000-0000-${String(n).padStart(12, "0")}`, checked: true, origin: { ...MEMBER_ORIGIN, confidence: "high" }, fit: null,
  producer, name, style: "red", country: "France", region: null, years: null, ...more,
} as FoundWine);
const entry = (entryId: string, producer: string, name: string, country: string): FoundWine => ({
  from: "catalog", entry: { catalog: "lwin", entryId }, fit: "part", producer, name, style: null, country, region: null, years: null,
});
export const INVENTED_WINES: readonly FoundWine[] = [
  page(1, "Domaine Fictif", "Les Terrasses", { region: "Loire" }),
  page(2, "Domaine Fictif", "Les Terrasses Vieilles Vignes", { region: "Loire" }),
  page(3, "Château Nulpart Baron", "Grand Vin", { region: "Bordeaux" }),
  page(4, "Château Nulpart Comtesse", "Grand Vin", { region: "Bordeaux" }),
  page(5, "Weingut Beispiel", "Müller-Thurgau", { style: "white", country: "Germany" }),
  page(6, "Tenuta Immaginaria", "Cuvée 1842", { style: "sparkling", country: "Italy" }),
  page(7, "Quinta Inventada", "Reserva", { country: "Portugal" }),
  page(8, "Quinta Inventada", "Reserva", { style: "white", country: "Portugal" }),
  entry("1000001", "Domaine Fictif", "Les Terrasses", "France"),
  entry("1000002", "Bodega Ninguna", "Garnacha", "Spain"),
];

/** The same word, or one letter wrong, missing, extra or swapped where the word of the wine has five letters or more. */
const isNearWord = (typed: string, word: string) => typed === word
  || (/^\p{L}+$/u.test(typed) && /^\p{L}{5,}$/u.test(word) && isOneLetterSlip(typed, word));
/**
 * Wines' `find` over a list, with the same words for how well a wine fits, the same order and the same end after `FIND_LIMIT`.
 * It knows less: a year fits only when it is part of a name, and a grape, the start of a word or a name typed without its
 * apostrophe doesn't fit. Rows that are equal in all stay in the order of the list.
 */
export function searchWines({ text, from }: LabelLookup, wines: readonly FoundWine[] = INVENTED_WINES): WinesRead<"find"> {
  const asked = allWordsOf(text);
  const found = wines.flatMap((wine) => {
    const there = allWordsOf([wine.producer, wine.name, wine.region, wine.country].join(" "));
    const hits = asked.filter((typed) => there.some((word) => isNearWord(typed, word))).length;
    const others = allWordsOf(`${wine.producer} ${wine.name}`).filter((word) => !asked.some((typed) => isNearWord(typed, word))).length;
    if ((from && wine.from !== from) || hits === 0 || hits * 2 < asked.length) return [];
    const fit = asked.every((word) => there.includes(word)) ? "exact" : hits === asked.length ? "close" : "part";
    return [{ wine: { ...wine, fit } as FoundWine, hits, others }];
  });
  found.sort((one, other) => Number(one.wine.from === "catalog") - Number(other.wine.from === "catalog")
    || fitRank(one.wine) - fitRank(other.wine) || other.hits - one.hits || one.others - other.others);
  const catalogs = (["xwines", "lwin"] as const).filter((name) => wines.some((wine) => wine.from === "catalog" && wine.entry.catalog === name));
  return { wines: found.slice(0, FIND_LIMIT).map(({ wine }) => wine), next: found.length > FIND_LIMIT ? "more" : null, catalogs };
}

/** What a reader could make of a label, with its usual mistakes, and the wine that was in the bottle: null when nobody has it here. */
export const INVENTED_LABELS: readonly { reading: LabelReading; wine: FoundWine | null }[] = [
  { reading: { state: "read", text: "Domaine Fictif\nLes Terrasses\n2019" }, wine: INVENTED_WINES[0] },
  { reading: { state: "read", text: "DOMAINE FICTIF Les Terrasses Vieilles Vignes 2018" }, wine: INVENTED_WINES[1] },
  { reading: { state: "read", text: "Chateau Nulpart Comtesse, Grand Vin, 2015" }, wine: INVENTED_WINES[3] },
  // The word that tells these two estates apart was in the glare.
  { reading: { state: "read", text: "Château Nulpart Grand Vin 2015" }, wine: INVENTED_WINES[3] },
  { reading: { state: "read", text: "Weingut Beispiel Muller Thurgau NV" }, wine: INVENTED_WINES[4] },
  { reading: { state: "read", text: "Weingut Beispeil Müller-Thurgau 2021" }, wine: INVENTED_WINES[4] },
  { reading: { state: "read", text: "Tenuta Immaginaria Cuvée 1842" }, wine: INVENTED_WINES[5] },
  // The words don't say that it is the white one.
  { reading: { state: "read", text: "Quinta Inventada Reserva 2020" }, wine: INVENTED_WINES[7] },
  { reading: { state: "read", text: "Bodega Ninguna Garnacha 2020" }, wine: INVENTED_WINES[9] },
  { reading: { state: "read", text: "Fictif" }, wine: INVENTED_WINES[0] },
  { reading: { state: "read", text: "Dcmoine Fjotif Les Tcrrosscs" }, wine: INVENTED_WINES[0] },
  { reading: { state: "read", text: "Domaine Fictif Les Terrasses Blanc 2022" }, wine: null },
  { reading: { state: "read", text: "Kellerei Nirgends Riesling 2020" }, wine: null },
  { reading: { state: "unreadable" }, wine: INVENTED_WINES[2] },
  { reading: { state: "several" }, wine: null },
];

/** Looks at nothing in the photo. It gives one of the invented labels by the size of the file, so the same photo gives the same label. */
export const inventedReader: LabelReader = async (photo) => INVENTED_LABELS[photo.length % INVENTED_LABELS.length].reading;
