import type { DemoStep } from "@/lib/pilot/demo";
import { demoWine } from "../wines/demo";
import { learnResultSchema, type LearnCommand } from "./port";

/** One short lesson, by the moderator for Terroir. Its words are general and nobody in the trade has checked them. */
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
  {
    name: "mira_finishes", by: "mira",
    command: ({ answerTo }) => {
      const lesson = learnResultSchema.parse(answerTo("learn/two_evenings"));
      if (lesson.kind !== "publish") throw new Error("learn/two_evenings published nothing");
      return { kind: "finish", lessonId: lesson.lessonId, version: lesson.published.version };
    },
  },
];
