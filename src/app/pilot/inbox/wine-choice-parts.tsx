import type { Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { CATALOGS, FITS, WINE_STYLES, type FoundWine } from "@/domains/pilot/wines/port";

import { mayPass } from "../setup/held-screen";
import type { Refused } from "../setup/setup-api";
import inbox from "./inbox.module.css";

export const SOFT = "text-control text-ink-soft";
export const TEXT_LINK = "inline-flex min-h-11 items-center justify-self-start text-control font-medium underline underline-offset-2 focus-ring";
/** A wine that only a catalog lists. */
export type EntryWine = Extract<FoundWine, { from: "catalog" }>;
/** A page, as far as the sheet needs to know it to ask for its vintages. */
export type PageWine = Pick<Extract<FoundWine, { from: "page" }>, "from" | "wineId" | "producer" | "name">;

/** What tells one wine in a list from another. */
export function About({ wine }: { wine: FoundWine | Omit<Extract<FoundWine, { from: "page" }>, "fit"> }) {
  const { producer, name, style, region, country, years } = wine, fit = "fit" in wine ? wine.fit : null;
  const about = [style && WINE_STYLES[style], region, country, years && (years.first === years.last ? years.first : `${years.first} to ${years.last}`)].filter(Boolean).join(", ");
  return (
    <>
      <span className="text-control font-medium">{name}</span>
      <span className="text-control">{producer}</span>
      {about ? <span className="text-body-sm text-ink-soft">{about}</span> : null}
      <span className="text-body-sm text-ink-soft">{fit && fit !== "exact" ? `${FITS[fit]}. ` : ""}{wine.from === "page" ? wine.origin.name : `From ${CATALOGS[wine.entry.catalog].name}`}</span>
    </>
  );
}

/** Why a read failed, and another try when that can help. */
export function Failed({ refused, again, retry }: { refused: Refused; again?: Ref<HTMLButtonElement>; retry: () => void }) {
  return (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{refused.message}</p>
      {mayPass(refused) ? <PressButton ref={again} size="sm" onClick={retry}>Try again</PressButton> : null}
    </div>
  );
}
