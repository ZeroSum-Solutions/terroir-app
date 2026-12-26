import type { ProducerCard } from "@/domains/pilot/producers/port";

let names: Intl.DisplayNames | null = null;
/** "Priorat, Spain". Call it in the browser: a server may name a country differently. */
export function placeWords({ region, country }: Pick<ProducerCard, "region" | "country">): string {
  names ??= new Intl.DisplayNames(["en"], { type: "region" });
  const land = names.of(country) ?? country;
  return region ? `${region}, ${land}` : land;
}

/** Until the owner decides how a producer is really checked, this says that it is a test and never "verified". */
export function TeamBadge() {
  return <span className="inline-flex shrink-0 items-center rounded-pill border border-edge px-xs py-3xs text-ledger text-ink">Team (test)</span>;
}
export const producerHref = (pageId: string) => `/pilot/producers?id=${pageId}`;
