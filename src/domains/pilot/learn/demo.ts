import type { DemoSoFar, DemoStep } from "@/lib/pilot/demo";
import { demoWine } from "../wines/demo";
import { learnResultSchema, type LearnCommand, type LessonContent } from "./port";

/** What a step published: the lesson, and its first version. */
function published({ answerTo }: DemoSoFar, step: "two_evenings" | "old_vines"): { lessonId: string; version: number } {
  const answer = learnResultSchema.parse(answerTo(`learn/${step}`));
  if (answer.kind !== "publish") throw new Error(`learn/${step} published nothing`);
  return { lessonId: answer.lessonId, version: answer.published.version };
}

const oldVines = (soFar: DemoSoFar): LessonContent => ({
  title: "What “old vines” tells you", summary: "Two words on many labels, and what you can and can’t read into them.",
  sections: [
    { heading: "Less fruit", text: "A very old vine usually gives fewer grapes than a young one. Some growers keep it all the same, because they like the wine it makes." },
    { heading: "Not a promise", text: "Old vines alone don’t make a good wine. The place, the year and the work in the cellar count as well." },
  ],
  sources: [{ title: "Forty rows on the hill", by: "An invented grower", url: null }], wines: [demoWine(soFar, "hill_red")],
});

/**
 * Three short lessons, by the moderator for Terroir. Their words are general and nobody in the trade has checked them. Their
 * sources are invented. The second one changes after Joss has finished it.
 */
export const demo: DemoStep<LearnCommand>[] = [
  {
    name: "two_evenings", by: "otto",
    command: (soFar) => ({
      kind: "publish", author: { kind: "terroir" },
      content: {
        title: "One bottle, two evenings", summary: "Taste a wine twice and see what air does to it.",
        sections: [
          { heading: "The first evening", text: "Pour a small glass as soon as the bottle is open. Write down three words: how it smells, how it feels, and how long the taste stays." },
          { heading: "The second evening", text: "Put the cork back and leave the bottle somewhere cool. The next day, pour the same small glass and write three words again." },
          { heading: "What to look for", text: "Some wines open up with a little air and some fade. Neither is wrong. Now you know which kind this one is." },
        ],
        sources: [{ title: "Notes from an invented tasting", by: "Terroir", url: null }], wines: [demoWine(soFar, "hill_red")],
      },
    }),
  },
  { name: "mira_finishes", by: "mira", command: (soFar) => ({ kind: "finish", ...published(soFar, "two_evenings") }) },
  { name: "old_vines", by: "otto", command: (soFar) => ({ kind: "publish", author: { kind: "terroir" }, content: oldVines(soFar) }) },
  { name: "joss_finishes_old_vines", by: "joss", command: (soFar) => ({ kind: "finish", ...published(soFar, "old_vines") }) },
  {
    name: "old_vines_how_old", by: "otto",
    command: (soFar) => {
      const { lessonId, version } = published(soFar, "old_vines");
      const content = oldVines(soFar);
      const howOld = { heading: "How old is old?", text: "In most places the law doesn’t say. One grower means thirty years and another means a hundred. If it matters to you, ask." };
      return { kind: "revise", lessonId, expectedVersion: version, note: "New part: how old an old vine is.", content: { ...content, sections: [...content.sections, howOld] } };
    },
  },
  {
    name: "label", by: "otto",
    command: (soFar) => ({
      kind: "publish", author: { kind: "terroir" },
      content: {
        title: "Three things to find on a label", summary: "Who made the wine, where it grew and in which year.",
        sections: [
          { heading: "Who", text: "Find the producer first. When you like a bottle, that is the name to remember: the same people often make other wines you will like." },
          { heading: "Where", text: "Look for the region. It tells you more about the taste than a picture of a castle does.\n\nSome labels name the grape as well, and some leave you to know it from the place." },
          { heading: "When", text: "The year is the year of the harvest. A bottle without one is usually a blend of several years. Many sparkling wines are made that way, so that they taste the same each time." },
        ],
        sources: [{ title: "A label, line by line", by: "An invented wine school", url: "https://example.org/a-label-line-by-line" }],
        wines: [demoWine(soFar, "lantern_white"), demoWine(soFar, "harbour_sparkling")],
      },
    }),
  },
];
