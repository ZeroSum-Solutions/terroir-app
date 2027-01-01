import type { DemoStep } from "@/lib/pilot/demo";
import { feedReceiptSchema } from "../feed/port";
import type { SafetyCommand } from "./port";

/** One report that waits on the moderation desk. */
export const demo: DemoStep<SafetyCommand>[] = [
  {
    name: "ines_reports_a_post", by: "ines",
    command: ({ answerTo }) => {
      const post = feedReceiptSchema.parse(answerTo("feed/mira_first_bottle"));
      if (!("postId" in post)) throw new Error("feed/mira_first_bottle is no post");
      return { kind: "report", item: { kind: "post", id: post.postId }, reason: "other", note: "An invented report, so that the desk has something on it." };
    },
  },
];
