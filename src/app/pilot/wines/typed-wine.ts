import { GRAPES_MAX, typedWineSchema, vintageSchema, VINTAGE_MAX, VINTAGE_MIN, WINE_TEXT_MAX, type Vintage } from "@/domains/pilot/wines/port";
import type { AddCommand } from "./wines-api";

/** The fields of the form that adds a wine, as somebody typed them. */
export const WINE_FIELDS = ["producer", "name", "style", "country", "region", "grapes", "year"] as const;
type FieldName = (typeof WINE_FIELDS)[number];
export type WineProblems = Partial<Record<FieldName, string>>;
export type Read = { ok: true; command: AddCommand } | { ok: false; problems: WineProblems };

const UNREADABLE = "These words can’t be saved. Type them again.";
const PROBLEMS: Record<FieldName, string> = {
  producer: UNREADABLE, name: UNREADABLE, country: UNREADABLE, region: UNREADABLE, style: "Choose one of the styles.",
  grapes: `Give each grape once, with commas between them, and at most ${GRAPES_MAX}.`, year: `Give a year between ${VINTAGE_MIN} and ${VINTAGE_MAX}.`,
};

/** The vintage that the fields `year` and `nonVintage` give, or what is wrong with them. Both empty is null: nobody knows it. */
export function readVintage(form: FormData): { vintage: Vintage | null; problem?: undefined } | { vintage: null; problem: string } {
  const year = String(form.get("year") ?? "").trim();
  if (form.get("nonVintage") !== null) return year === "" ? { vintage: "non_vintage" } : { vintage: null, problem: "Give a year, or say that the label has none, but not both." };
  if (year === "") return { vintage: null };
  const { data } = vintageSchema.safeParse(/^\d{4}$/u.test(year) ? Number(year) : Number.NaN);
  return data === undefined ? { vintage: null, problem: PROBLEMS.year } : { vintage: data };
}

/** Makes the command. What was left empty is not known, and nothing is guessed for it. */
export function readWineForm(form: FormData): Read {
  const said = (name: string) => String(form.get(name) ?? "").trim(), known = (name: string) => said(name) || null;
  const problems: WineProblems = {};
  const { vintage, problem } = readVintage(form);
  if (problem) problems.year = problem;
  const wine = typedWineSchema.safeParse({
    producer: said("producer"), name: said("name"), style: known("style"), country: known("country"), region: known("region"),
    grapes: said("grapes").split(/[,;\n]/u).map((grape) => grape.trim()).filter(Boolean),
  });
  for (const { path } of wine.error?.issues ?? []) {
    const field = path[0] as FieldName;
    problems[field] ??= PROBLEMS[field];
  }
  if (said("producer") === "") problems.producer = "Type the producer, as the label says it.";
  if (said("name") === "") problems.name = "Type the name of the wine, as the label says it.";
  if (!wine.success || Object.keys(problems).length > 0) return { ok: false, problems };
  return { ok: true, command: { kind: "add_wine", wine: wine.data, vintage, notThese: [] } };
}
export const FIELD_MAX = { producer: WINE_TEXT_MAX, name: WINE_TEXT_MAX, country: 100, region: WINE_TEXT_MAX } as const;
