import type { ProducerRefusalCode } from "./refusals";

/**
 * Who may do what for a producer page, as plain functions. The database applies the same rules, and other lanes' `fake.ts`
 * call these through `port.ts`. The person's own standing is another question, which `assert_can_act` in `safety/port.ts`
 * answers. A lane that writes as a page asks that after `assert_page_act`, which can wait.
 */

/** A manager runs the page and its team. A writer speaks for the page. */
export const PRODUCER_ROLES = ["manager", "writer"] as const;
export type ProducerRole = (typeof PRODUCER_ROLES)[number];

/**
 *   edit      change the page's own words and photos     announce  write a post as the page
 *   team      change a role, remove somebody             message   read and answer what people write to the page
 *   invite    ask somebody onto the team                 teach     write a lesson as the page
 */
const ACTS = {
  edit: ["manager"], team: ["manager"], invite: ["manager"],
  announce: PRODUCER_ROLES, message: PRODUCER_ROLES, teach: PRODUCER_ROLES,
} as const satisfies Record<string, readonly ProducerRole[]>;
export type PageAct = keyof typeof ACTS;
export const PAGE_ACTS = Object.keys(ACTS) as PageAct[];
/** What still works on a page that a moderator hid: cleaning it up, so that it can be restored. */
const WHILE_HIDDEN: readonly PageAct[] = ["edit", "team"];

export function mayAct(role: ProducerRole | null, act: PageAct): boolean {
  return role !== null && (ACTS[act] as readonly ProducerRole[]).includes(role);
}

export type PageActFacts = {
  page: "visible" | "hidden" | "missing";
  /** The switch of the kind `producer_page`. What is written as the page needs its own switch too. */
  switchedOn: boolean;
  /** The person's place on the team that runs the page now. An earlier place, a claim and an invitation give none. */
  role: ProducerRole | null;
  act: PageAct;
};

/** `assert_page_act`: the first reason why this person may not do this for the page now, or null. */
export function pageActRefusal({ page, switchedOn, role, act }: PageActFacts): ProducerRefusalCode | null {
  if (page === "missing" || (page === "hidden" && role === null)) return "PRODUCER_NOT_FOUND";
  if (role === null) return "PRODUCER_NOT_ON_TEAM";
  if (!mayAct(role, act)) return "PRODUCER_MANAGERS_ONLY";
  if (page === "hidden" && !WHILE_HIDDEN.includes(act)) return "PRODUCER_HIDDEN";
  return switchedOn ? null : "SAFETY_NOT_OPEN";
}

/**
 * Whether somebody with this role may change or delete one post or lesson that was written as the page: its writer, or any
 * manager. To change it, `pageActRefusal` must allow the act now too. To delete it, or to choose fewer readers for a post, nothing
 * else is asked, except that a suspended manager can't delete what a colleague wrote (STANDING in `port.ts`). One thing a
 * manager can't do is change another person's post, its readers included: a moderator who finds the post bad warns or suspends
 * its writer, and that must be who wrote the words.
 * `sameTeam`: it holds the id of the team that runs the page now. What an earlier team wrote stays as it was, or a false team
 * could rewrite it for good.
 */
export function mayChange({ item, act, role, wroteIt, sameTeam }: {
  item: "post" | "lesson"; act: "change" | "delete"; role: ProducerRole | null; wroteIt: boolean; sameTeam: boolean;
}): boolean {
  if (!sameTeam || role === null) return false;
  return wroteIt || (role === "manager" && !(item === "post" && act === "change"));
}
