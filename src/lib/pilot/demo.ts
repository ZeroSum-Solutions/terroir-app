/**
 * Invented data for the consumer side of a local stack. A lane adds `src/domains/pilot/<set>/demo.ts`:
 *
 *   export const demo: DemoStep<StoryCommand>[] = [{ name: "watch_hill_red", by: "mira", command: ({ answerTo }) => ({ kind: "watch", … }) }];
 *
 * `pnpm demo:consumer` sends the steps to the running local app, so every one passes the same checks as a real command. A step
 * is left out while its route doesn't take it yet or a step it uses was left out, and so is what follows it in its lane. Every
 * kind of content is switched on first. A long demo.ts can be split over files named demo-<name>.ts beside it.
 *
 * Run again, it adds what is new. That stops at a step whose things were changed since, by hand or by another step: hidden,
 * merged or deleted. The local database is then built anew.
 *
 * Every person, place, producer and wine in them is invented. Countries, regions and grapes are real. Only demo files and that command use this file.
 */

/** The members of the demo. All of them have joined and said their age. `otto` is a moderator. */
export const DEMO_PEOPLE = {
  mira: { handle: "mira_tolland", displayName: "Mira Tolland" },
  joss: { handle: "joss_penhallow", displayName: "Joss Penhallow" },
  ines: { handle: "ines_farrow", displayName: "Ines Farrow" },
  otto: { handle: "otto_quillan", displayName: "Otto Quillan" },
} as const;
export type DemoPerson = keyof typeof DEMO_PEOPLE;

/** What a step may use of the people, and of the steps before it. */
export type DemoSoFar = {
  /** The public id of a member, as other lanes' commands name them. */
  memberId: (person: DemoPerson) => string;
  /** The id of a member's own cellar, for a command that names what is in it. */
  tenantId: (person: DemoPerson) => string;
  /** The answer to an earlier step, as `answerTo("wines/hill_red")`. Read it with the schema of that lane's port. */
  answerTo: (step: `${string}/${string}`) => unknown;
};

/**
 * One command, as the lane's port names it: without the fields around it (version, account, operation key), which
 * `pnpm demo:consumer` adds. The key comes from the lane and `name`. So a second run writes nothing twice, and a step that
 * changed needs a new name.
 */
export type DemoStep<Command extends object = Record<string, unknown>> = { name: string; by: DemoPerson; command: (soFar: DemoSoFar) => Command };
