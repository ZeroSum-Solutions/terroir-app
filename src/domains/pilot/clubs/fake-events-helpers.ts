import { beforeEach, expect } from "vitest";

import type { PickedWine } from "@/domains/pilot/wines/port";

import { FakeTastings } from "./fake-events";
import {
  EVENTS_VIEWS, eventsResultSchema, matchesEventsResult,
  type ClubAccess, type ClubsCommand, type ClubsResult, type EventsCommand, type EventsQuery, type EventsRead, type EventsRequest, type EventsResult,
} from "./port";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Accounts, and the public member id of each. */
export const [ana, bo, cy, di, eve] = [1, 2, 3, 4, 5].map(uuid);
export const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export let clubs: FakeTastings;
let time: number, ids: number;
/** Lets some milliseconds pass. */
export const pass = (ms: number) => { time += ms; };
export const enter = (accountId: string, n: number) => clubs.join({ accountId, memberId: member(accountId), handle: `person_${n}`, displayName: `Person ${n}` });

/** A command about the club itself: who is in it, and its words. Its own tests are beside the first fake. */
export async function sendClub(accountId: string, command: ClubsCommand): Promise<ClubsResult | string> {
  const answer = await clubs.as(accountId).run({ version: 1, accountId, operationKey: uuid(++ids), command });
  return answer.ok ? answer.value : answer.refusal;
}
export const words = (access: ClubAccess, name = "Tuesday Tasters") => ({ name, about: "One region a month.", area: "Porto", access });
export const admit = (clubId: string, accountId: string, from: "none" | "asked" = "none") => ({ kind: "admit_person" as const, clubId, memberId: member(accountId), from });
export const remove = (clubId: string, accountId: string, from: "asked" | "invited" | "member" | "organiser" = "member") => ({ kind: "remove_person" as const, clubId, memberId: member(accountId), from });
export const role = (clubId: string, accountId: string, to: "organiser" | "member", n?: number) => ({ kind: "set_role" as const, clubId, memberId: n ? uuid(n) : member(accountId), role: to });
/** A club with Ana first, Bo made an organiser after her, and Cy a member. */
export async function crowd(access: ClubAccess = "public") {
  const started = await sendClub(ana, { kind: "start_club", ...words("public") });
  if (typeof started === "string") throw new Error(started);
  const { clubId } = started;
  for (const who of [bo, cy]) await sendClub(who, { kind: "join_club", clubId });
  for (const by of [ana, bo]) await sendClub(by, role(clubId, bo, "organiser"));
  clubs.notices = [];
  if (access !== "public") await sendClub(ana, { kind: "save_club", clubId, expectedVersion: 1, ...words(access) });
  return clubId;
}

/** The clubs of these tests start on 26 December 2026 at noon UTC, and the tasting is a day later in Porto. */
export const details = {
  title: "Six reds from the Douro", about: "Bring a glass.", audience: "everyone", blind: false, startsLocal: "2026-12-27T19:00", timeZone: "Europe/Lisbon", minutes: 120,
  area: "Ribeira", address: "12 Example Street", seats: 2,
} as const;
export const UNTIL_START = 31 * HOUR;
export const [red, white, rose]: PickedWine[] = [51, 52, 53].map((n) => ({ wineId: uuid(n), editionId: null }));
let keys = 0;

beforeEach(() => {
  time = Date.parse("2026-12-26T12:00:00Z");
  ids = 10_000;
  clubs = new FakeTastings(() => time, () => uuid(++ids));
  [ana, bo, cy, di, eve].forEach(enter);
  for (const [n, wine] of [red, white, rose].entries()) {
    clubs.addWine({ ...wine, producer: "Quinta de Exemplo", name: `Wine ${n}`, vintage: null, style: null });
  }
});

export async function send(accountId: string, command: EventsCommand, operationKey = uuid(50_000 + (keys += 1))): Promise<EventsResult | string> {
  const sent: EventsRequest = { version: 1, accountId, operationKey, command };
  const answer = await clubs.tastingsAs(accountId).run(sent);
  if (!answer.ok) return answer.refusal;
  expect(matchesEventsResult(sent, eventsResultSchema.parse(answer.value))).toBe(true);
  return answer.value;
}
export async function read<Q extends EventsQuery>(accountId: string | null, query: Q): Promise<EventsRead<Q["view"]>> {
  const answer = await clubs.tastingsAs(accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(EVENTS_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
  return answer.value;
}
export const refusalOf = async (accountId: string | null, query: EventsQuery) => {
  const answer = await clubs.tastingsAs(accountId).read(query);
  return answer.ok ? null : answer.refusal;
};
type Details = Omit<Extract<EventsCommand, { kind: "plan_event" }>, "kind" | "clubId">;
export async function plan(clubId: string, change: Partial<Details> = {}, by = ana): Promise<string> {
  const planned = await send(by, { kind: "plan_event", clubId, ...details, ...change });
  if (typeof planned === "string" || planned.kind !== "plan_event") throw new Error(String(planned));
  return planned.eventId;
}
export const save = (eventId: string, expectedVersion: number, change: Partial<Details> = {}): EventsCommand => ({ kind: "save_event", eventId, expectedVersion, ...details, ...change });
export const come = (who: string, eventId: string, coming = true) => send(who, { kind: "answer_event", eventId, coming });
export const keepOut = (eventId: string, who: string, out = true): EventsCommand => ({ kind: "keep_out", eventId, memberId: member(who), out });
export const note = (eventId: string, pourId: string, said: string | null, halfStars: number | null = null): EventsCommand => ({ kind: "save_note", eventId, pourId, words: said, halfStars });
export const page = (who: string | null, eventId: string) => read(who, { view: "event", eventId });
export const seat = async (who: string, eventId: string) => (await page(who, eventId)).me?.seat;
export const guests = async (who: string, eventId: string, list: "going" | "waiting" | "kept_out" = "going") =>
  (await read(who, { view: "guests", eventId, list })).rows.map(({ person }) => ("memberId" in person ? person.memberId : person.state));
export const notesOn = async (who: string, eventId: string, pourId: string) => (await read(who, { view: "notes", eventId, pourId })).rows.map(({ words: said }) => said);
export async function pour(eventId: string, wines: PickedWine[], expectedVersion = 1): Promise<string[]> {
  await send(ana, { kind: "save_wines", eventId, expectedVersion, wines: wines.map((wine) => ({ wine })) });
  return (await page(ana, eventId)).wines.map(({ pourId }) => pourId);
}
export const told = () => clubs.eventNotices.map(({ to, kind }) => [to, kind]);
export const profile = (who: string) => clubs.members.get(member(who))!;
/** Ana and Bo run it, Cy, Di and Eve are members. */
export async function club() {
  const clubId = await crowd();
  for (const who of [di, eve]) await sendClub(who, { kind: "join_club", clubId });
  return clubId;
}
