"use client";

import { isFact, type CardOf, type SentencePart } from "@/lens/core/cards";
import { CardFrame } from "../card-frame";
import { ScenePhoto, type Scene } from "../photo";

type Run = { chip: Extract<SentencePart, { label: string }>; glued: string } | { text: string };

/** Joins each chip to the punctuation right after it ("." or ","), so a line never starts with that punctuation. */
export function glueRuns(sentence: SentencePart[]): Run[] {
  const runs: Run[] = [];
  sentence.forEach((part, i) => {
    if (isFact(part)) { runs.push({ chip: part, glued: "" }); return; }
    const previous = runs.at(-1);
    const lead = i > 0 && previous && "chip" in previous ? part.text.match(/^[^\s\p{L}\p{N}]+/u)?.[0] ?? "" : "";
    if (lead && previous && "chip" in previous) previous.glued = lead;
    if (part.text.length > lead.length) runs.push({ text: part.text.slice(lead.length) });
  });
  return runs;
}

/** A fact label split for the sentence (what is set bold) and for its stat tile (figure and caption). Display only. */
/** A place path ("Main cellar · Shelf B") shows its last step; the rest stays in the text for screen readers. */
export function factParts(label: string): { quiet: string; strong: string; rest: string; figure: string | null; caption: string } {
  const at = label.lastIndexOf(" · ");
  const quiet = at < 0 ? "" : label.slice(0, at + 3);
  const tail = label.slice(quiet.length);
  // "Shelf B: 0 of 6 counted"
  const counted = tail.match(/^(.+?):\s*(\d+ of \d+)\s+(.+)$/);
  if (counted) return { quiet, strong: counted[1], rest: `: ${counted[2]} ${counted[3]}`, figure: counted[2], caption: `${counted[1]} ${counted[3]}` };
  // "3 bottles open", "1 delivery to receive"
  const numbered = tail.match(/^(\d+)\s+(\S+)(.*)$/);
  if (numbered) return { quiet, strong: `${numbered[1]} ${numbered[2]}`, rest: numbered[3], figure: numbered[1], caption: `${numbered[2]}${numbered[3]}` };
  return { quiet, strong: tail, rest: "", figure: null, caption: tail };
}

/** The brief's photograph: a row of bottles before service, a pour for the collector's evening. */
const BRIEF_SCENE: Record<string, Scene> = { "brief-collector": "hands" };

export function BriefCard({ card }: { card: CardOf<"brief"> }) {
  const facts = card.sentence.filter(isFact);
  const scene = BRIEF_SCENE[card.id] ?? "bottles";
  return (
    <CardFrame card={card}>
      <div className="brief-stage" data-scene={scene}><ScenePhoto scene={scene} /></div>
      <p className="text-body-lg text-ink-soft">
        {glueRuns(card.sentence).map((run, i) => {
          if (!("chip" in run)) return <span key={i}>{run.text}</span>;
          const { quiet, strong, rest } = factParts(run.chip.label);
          return (
            <span key={i} className="whitespace-nowrap">
              <a href={`#${run.chip.targetCardId}`} className="fact-link focus-ring">{quiet ? <span className="sr-only">{quiet}</span> : null}<strong>{strong}</strong>{rest}</a>{run.glued}
            </span>
          );
        })}
      </p>
      {facts.length > 0 ? (
        // The sentence holds the one set of links. The tiles only restate its facts at a glance: no link, no click.
        <div aria-hidden="true" className="mt-sm grid gap-xs" style={{ gridTemplateColumns: `repeat(${facts.length}, minmax(0, 1fr))` }}>
          {facts.map((fact) => {
            const { figure, caption } = factParts(fact.label);
            return (
              <div key={fact.targetCardId} className="stat-tile">
                {figure ? <span className="stat-tile-figure font-figure tabular">{figure}</span> : null}
                <span className={figure ? "stat-tile-caption" : "stat-tile-title"}>{caption}</span>
              </div>
            );
          })}
        </div>
      ) : null}
    </CardFrame>
  );
}

export function NoteCard({ card }: { card: CardOf<"note"> }) {
  return <CardFrame card={card}><p className="text-body text-ink">{card.text}</p></CardFrame>;
}

export function UnavailableCard({ card }: { card: CardOf<"unavailable"> }) {
  return <CardFrame card={card} caption="Unavailable"><p className="text-body text-ink-soft">{card.reason}</p></CardFrame>;
}
