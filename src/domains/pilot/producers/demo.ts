import type { DemoStep } from "@/lib/pilot/demo";
import { producerResultSchema, type ProducerCommand } from "./port";

/** A page with a team, which the moderator let in, and a page that nobody has claimed yet. */
export const demo: DemoStep<ProducerCommand>[] = [
  { name: "tolland_hill", by: "joss", command: () => ({ kind: "add_page", name: "Tolland Hill", country: "FR" }) },
  { name: "farrow_and_quill", by: "mira", command: () => ({ kind: "add_page", name: "Farrow and Quill", country: "DE" }) },
  {
    name: "ines_claims_tolland_hill", by: "ines",
    command: ({ answerTo }) => ({ kind: "claim", pageId: producerResultSchema.parse(answerTo("producers/tolland_hill")).pageId, statement: "I make the wine at this invented estate." }),
  },
  {
    name: "otto_lets_ines_in", by: "otto",
    command: ({ answerTo }) => ({
      kind: "decide_claim", claimId: producerResultSchema.parse(answerTo("producers/ines_claims_tolland_hill")).claimId!, accept: true, note: "An invented claim on a local database.", claimsSeen: 1,
    }),
  },
  {
    name: "ines_asks_joss_to_help", by: "ines",
    command: ({ answerTo, memberId }) => ({ kind: "invite", pageId: producerResultSchema.parse(answerTo("producers/tolland_hill")).pageId, memberId: memberId("joss"), role: "writer" }),
  },
];
