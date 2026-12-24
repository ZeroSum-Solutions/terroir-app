import { PAIRING_GUIDE } from "@/domains/wine-knowledge/pairing-guide";
import type { FactSource } from "@/domains/wine-knowledge/recorded-facts";
import type { WineMatch } from "@/domains/wine-knowledge/find-wines";
import { venueTimeInSentence } from "../today/venue-time";
import { sourceKindLabel } from "./discovery-words";

type Cited = { text: string; assertionIds: string[]; sources: FactSource[] };

/** Statements resting on the same sources are read together, so a source is named once. */
function bySource(items: readonly Cited[]): Array<{ key: string; texts: string[]; sources: FactSource[] }> {
  const groups = new Map<string, { key: string; texts: string[]; sources: FactSource[] }>();
  for (const item of items) {
    const key = item.assertionIds.join();
    const group = groups.get(key);
    if (group) group.texts.push(item.text); else groups.set(key, { key, texts: [item.text], sources: item.sources });
  }
  return [...groups.values()];
}

export function SourceLines({ sources, shown = true }: { sources: readonly FactSource[]; shown?: boolean }) {
  return sources.map(s => <span hidden={!shown} key={s.assertionId} data-cited-assertion-id={s.assertionId} className="block text-grey">
    {sourceKindLabel(s.sourceKind)} · {s.sourceRef} · noted {venueTimeInSentence(s.observedAt) ?? "on an unknown date"}
  </span>);
}

function Statements({ label, items, sources }: { label: string; items: readonly Cited[]; sources: boolean }) {
  return bySource(items).map((group, i) => <p key={group.key} className="mt-3xs">
    {i === 0 ? <strong className="font-medium text-ink">{label}: </strong> : null}{group.texts.join(" ")}
    <SourceLines sources={group.sources} shown={sources} />
  </p>);
}

/** Why a wine is in the results: each statement with the recorded facts behind it, and what isn't known. A closed row leaves the sources for when it is opened. */
export function WhyMatch({ match, sources = true }: { match: WineMatch; sources?: boolean }) {
  const named = match.matchedName.map(name => `“${name}”`).join(" and ");
  return <div data-why className="mt-xs break-words text-control">
    {named ? <p><strong className="font-medium text-ink">Found by name: </strong>the label matches {named}.</p> : null}
    <Statements label="Why" items={match.reasons} sources={sources} />
    <Statements label="Against" items={match.cautions} sources={sources} />
    <Statements label="Not used" items={match.disagreements} sources={sources} />
    {match.unknown.length ? <p className="mt-xs text-ink-soft">Not recorded: {match.unknown.join(", ")}.</p> : null}
    {match.grapesUnclear ? <p className="mt-xs text-ink-soft">Grapes are recorded, but not clearly enough to say which.</p> : null}
  </div>;
}

export function GuideNote() {
  return <p className="mt-xs text-control text-ink-soft">“Suits” comes from the {PAIRING_GUIDE.label}, version {PAIRING_GUIDE.version}: general rules from a dish to a style, body and sweetness. It isn’t a tasting of these bottles.</p>;
}
