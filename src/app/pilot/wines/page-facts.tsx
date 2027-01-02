import { WINE_STYLES, type WinesRead } from "@/domains/pilot/wines/port";
import { yearsOf } from "./wine-row";

/** A page as the list of pairs names it. */
export type PageRow = WinesRead<"merges">["merges"][number]["goes"];
export const titleOf = ({ producer, name }: Pick<PageRow, "producer" | "name">) => `${producer}, ${name}`;

/** The same of a page that was read whole. */
export function rowOf({ wineId, checked, origin, producer, name, facts, vintages }: WinesRead<"wine">): PageRow {
  const row: PageRow = { from: "page", wineId, checked, origin, producer, name, style: null, country: null, region: null, years: null };
  for (const fact of facts) if (fact.field !== "grapes") Object.assign(row, { [fact.field]: fact.value });
  const years = vintages.flatMap(({ vintage }) => vintage === "non_vintage" ? [] : [vintage]);
  return years.length === 0 ? row : { ...row, years: { first: Math.min(...years), last: Math.max(...years) } };
}

/** What tells two pages apart, and nothing that the list doesn't know. */
export function PageFacts({ page: { producer, name, style, region, country, years, checked } }: { page: PageRow }) {
  const about = [style && WINE_STYLES[style], region, country].filter(Boolean).join(", ");
  return (
    <>
      <p className="font-serif text-body-lg font-semibold wrap-anywhere">{name}</p>
      <p className="font-medium wrap-anywhere">{producer}</p>
      <p className="text-ink-soft wrap-anywhere">{about || "No style or place given"}</p>
      <p className="text-ink-soft">{yearsOf(years) ?? "No year given"}. {checked ? "A moderator checked it." : "Not checked yet."}</p>
    </>
  );
}
