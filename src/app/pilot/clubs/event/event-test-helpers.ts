import { beforeEach, vi } from "vitest";

import type { EventsCommand } from "@/domains/pilot/clubs/port";

import { ana, eachTest, member, uuid } from "../clubs-test-helpers";

export const HOUR = 3_600_000;
/** Two wines that have a page. */
export const [red, white] = [51, 52].map((n) => ({ wineId: uuid(n), editionId: null }));
type Details = Omit<Extract<EventsCommand, { kind: "plan_event" }>, "kind" | "clubId">;
/** A day after the clock of the pretend server starts. */
export const details: Details = {
  title: "Six reds from the Douro", about: "Bring a glass.\n\nWe start on time.", audience: "everyone", blind: false, startsLocal: "2026-12-27T19:00", timeZone: "Europe/Lisbon", minutes: 120,
  area: "Ribeira", address: "12 Example Street\nSecond floor", seats: 2,
};

/** As `eachTest`, with tastings open and the page's clock on the server's time. */
export function eachTastingTest() {
  const here = eachTest();
  beforeEach(() => {
    const { server } = here;
    server.hasTastings = true;
    vi.spyOn(Date, "now").mockImplementation(() => server.time.now);
    for (const [n, wine] of [red, white].entries()) server.clubs.addWine({ ...wine, producer: "Quinta de Exemplo", name: `Wine ${n + 1}`, vintage: null, style: null });
  });
  return Object.assign(here, {
    /** A tasting of Ana's, in a club of hers where these people are members. */
    async tasting(change: Partial<Details> = {}, ...members: string[]) {
      const { server } = here, clubId = await server.start("public");
      for (const who of members) await server.run(who, { kind: "join_club", clubId });
      const { eventId } = await server.plan(ana, { kind: "plan_event", clubId, ...details, ...change });
      return { clubId, eventId };
    },
    /** Puts both wines on the list of a new tasting, and answers with their pours. */
    async pour(eventId: string) {
      await here.server.plan(ana, { kind: "save_wines", eventId, expectedVersion: 1, wines: [{ wine: red }, { wine: white }] });
      const answer = await here.server.clubs.tastingsAs(ana).read({ view: "event", eventId });
      if (!answer.ok) throw new Error(answer.refusal);
      return answer.value.wines.map(({ pourId }) => pourId);
    },
    put: (clubId: string, who: string) => here.server.run(ana, { kind: "remove_person", clubId, memberId: member(who), from: "member" }),
  });
}
