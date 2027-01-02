import type { DemoStep } from "@/lib/pilot/demo";
import type { MemberCommand } from "./port";

type Bare<Command> = Command extends unknown ? Omit<Command, "version" | "accountId" | "operationKey"> : never;

/** A new profile is for followers only, so each of the two says yes to the other. Ines still waits for an answer. */
export const demo: DemoStep<Bare<MemberCommand>>[] = [
  { name: "mira_asks_joss", by: "mira", command: ({ memberId }) => ({ kind: "follow", memberId: memberId("joss") }) },
  { name: "joss_says_yes", by: "joss", command: ({ memberId }) => ({ kind: "answer_follow", memberId: memberId("mira"), accept: true }) },
  { name: "joss_asks_mira", by: "joss", command: ({ memberId }) => ({ kind: "follow", memberId: memberId("mira") }) },
  { name: "mira_says_yes", by: "mira", command: ({ memberId }) => ({ kind: "answer_follow", memberId: memberId("joss"), accept: true }) },
  { name: "ines_asks_mira", by: "ines", command: ({ memberId }) => ({ kind: "follow", memberId: memberId("mira") }) },
];
