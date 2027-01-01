import type { DemoPerson, DemoStep } from "@/lib/pilot/demo";
import { demoWine } from "../wines/demo";
import { inboxResultSchema, type InboxCommand } from "./port";

const write = (to: DemoPerson, from: DemoPerson, text: string): DemoStep<InboxCommand>["command"] => ({ memberId }) =>
  ({ kind: "send", to: { kind: "member", memberId: memberId(to), from: memberId(from) }, text, wine: null, photos: [] });

/** A chat between two people who follow each other, with a wine in it, and a first message that waits for a yes. */
export const demo: DemoStep<InboxCommand>[] = [
  { name: "mira_writes", by: "mira", command: write("joss", "mira", "Come and taste the red on Saturday?") },
  {
    name: "joss_answers_with_a_wine", by: "joss",
    command: (soFar) => {
      const sent = inboxResultSchema.parse(soFar.answerTo("inbox/mira_writes"));
      if (sent.kind !== "send") throw new Error("inbox/mira_writes sent nothing");
      return { kind: "send", to: { kind: "chat", chatId: sent.chatId }, text: "Gladly. I will bring this one.", wine: demoWine(soFar, "harbour_sparkling"), photos: [] };
    },
  },
  { name: "ines_writes_to_otto", by: "ines", command: write("otto", "ines", "Hello Otto, we have not met. Do you ever come to tastings?") },
];
