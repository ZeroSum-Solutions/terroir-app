// The stories of tastings, once in SQL and once in the fake of the port. The stories are those that supabase/tests/0236_club_events.sql plays in the
// database, so a rule that changes on one side only fails here or there. What a line may say is in that file, at `pg_temp.step`.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { eventTimeOf } from "@/domains/pilot/clubs/event-rules";
import { FakeTastings } from "@/domains/pilot/clubs/fake-events";
import { eventsCommandSchema, eventsQuerySchema, type ClubAccess, type ClubsCommand, type EventsCommand, type EventsQuery, type EventsRead } from "@/domains/pilot/clubs/port";
import type { Person } from "@/domains/pilot/people/port";

const suite = readFileSync("supabase/tests/0236_club_events.sql", "utf8");
const stories = [...suite.slice(suite.indexOf("-- stories\n"), suite.indexOf("-- end of stories")).matchAll(/\('((?:[^']|'')+)',\$s\$\n([^$]+)\$s\$\)/g)]
  .map(([, name, lines]) => [name.replaceAll("''", "'"), lines] as const);

const NAMES = ["ana", "bo", "cy", "di", "eve", "ned"];
const HOUR = 3_600_000;
const CHANGES: Record<string, object> = {
  on: { disabled: false }, off: { disabled: true }, suspended: { suspended: true }, free: { suspended: false }, withdrawn: { consent: "withdrawn" }, given: { consent: "given" },
  aged: { ageConfirmed: true }, unaged: { ageConfirmed: false },
};
type Details = Omit<Extract<EventsCommand, { kind: "plan_event" }>, "kind" | "clubId">;
/** What the fakes hold, looked at from outside. */
type Inside = {
  clubs: Map<string, { version: number; rows: object[] }>;
  tastings: Map<string, Omit<Details, "startsLocal" | "timeZone" | "minutes"> & { eventId: string; time: { startsLocal: string; timeZone: string; startsAt: string; endsAt: string }; pours: { pourId: string }[]; notes: { noteId: string; pourId: string; accountId: string; hidden: boolean }[] }>;
};

class Refusal extends Error {}
function value<T>(answer: { ok: true; value: T } | { ok: false; refusal: string }): T {
  if (!answer.ok) throw new Refusal(answer.refusal.replace("EVENTS_", ""));
  return answer.value;
}
const list = (some: readonly string[]) => some.join("+") || "-";
const eventOf = (pour: string) => pour.replace(/\d+$/, "");

class Stage {
  private time = Date.parse("2026-12-26T12:00:00Z");
  private ids = 0;
  private readonly clubs = new FakeTastings(() => this.time, () => this.newId());
  /** Everything by name, the last id last. */
  private readonly known = new Map<string, string[]>();

  constructor() {
    for (const name of NAMES) this.joins(name);
    for (const name of ["red", "white", "rose"]) this.wine(this.keep(name, this.newId()), null, name);
    this.wine(this.id("red"), this.keep("old", this.newId()), "red");
  }

  private get inside() { return this.clubs as unknown as Inside; }
  private wine(wineId: string, editionId: string | null, name: string) { this.clubs.addWine({ wineId, editionId, producer: "Suite 0236", name, vintage: editionId ? 2007 : null, style: "red" }); }
  private newId() { this.ids += 1; return `f2363000-0000-4000-8000-${String(this.ids).padStart(12, "0")}`; }
  private account(name: string) { return name === "visitor" ? null : `f2361000-0000-4000-8000-${String(NAMES.indexOf(name) + 1).padStart(12, "0")}`; }
  private keep(name: string, id: string) { this.known.set(name, [...this.known.get(name) ?? [], id]); return id; }
  private id(said = ""): string {
    const [name, old] = said.split(".");
    return this.known.get(name)?.at(old ? -2 : -1) ?? "f2369999-0000-4000-8000-000000000000";
  }
  private name(id: string) {
    const [name, ids] = [...this.known].find(([, all]) => all.includes(id))!;
    return ids.at(-1) === id ? name : `${name}.old`;
  }
  private isKnown(id: string) { return [...this.known.values()].some((all) => all.includes(id)); }
  private joins(name: string) { this.clubs.join({ accountId: this.account(name)!, memberId: this.keep(name, this.newId()), handle: `${name}_pours`, displayName: name }); }
  private person(person: Person) { return person.state === "former" ? "former" : `${this.name(person.memberId)}${person.state === "hidden" ? "?" : ""}`; }
  private poured(wine: { wineId: string; editionId: string | null } | null) { return wine ? `${this.name(wine.wineId)}${wine.editionId ? `/${this.name(wine.editionId)}` : ""}` : "?"; }

  private details(before: Details, words: string[]): Details {
    const pairs = words.flatMap((key, n) => (n % 2 ? [] : [[key, words[n + 1]]]));
    return pairs.reduce((all, [key, said]) => ({
      ...all, [({ starts: "startsLocal", at: "startsLocal", zone: "timeZone" } as Record<string, string>)[key] ?? key]: said === "-" ? null : key === "seats" || key === "minutes" ? Number(said) : key === "blind" ? said === "on"
        : key === "starts" ? new Date(this.time + Number(said) * HOUR).toISOString().slice(0, 16) : said,
    }), before);
  }
  private fresh(name: string): Details {
    return { title: `Tasting ${name}`, about: "Bring a glass.", audience: "everyone", blind: false, startsLocal: "", timeZone: "Africa/Abidjan", minutes: 120, area: "Ribeira", address: "12 Example Street", seats: null };
  }
  private stored(eventId: string): Details {
    const tasting = this.inside.tastings.get(eventId);
    if (!tasting) return this.details(this.fresh("none"), ["starts", "30"]);
    const { title, about, audience, blind, area, address, seats, time } = tasting;
    return { title, about, audience, blind, area, address, seats, startsLocal: time.startsLocal, timeZone: time.timeZone, minutes: (Date.parse(time.endsAt) - Date.parse(time.startsAt)) / 60_000 };
  }

  private async read<Q extends EventsQuery>(who: string, query: Q): Promise<EventsRead<Q["view"]>> { return value(await this.clubs.tastingsAs(this.account(who)).read(query)); }
  private async run(who: string, command: EventsCommand) {
    return value(await this.clubs.tastingsAs(this.account(who)).run({ version: 1, accountId: this.account(who)!, operationKey: this.newId(), command }));
  }
  private async sees(who: string, id: string, reports: boolean): Promise<boolean> {
    const account = this.account(who)!, { clubs } = this;
    if (this.inside.clubs.has(id)) return reports ? clubs.mayReport(account, id) : clubs.sees(account, id);
    if (this.inside.tastings.has(id)) return reports ? clubs.mayReportEvent(account, id) : clubs.seesEvent(account, id);
    if (reports) return clubs.mayReportNote(account, id);
    // The fake has no `can_see` for a note: it is the list without what a moderator hid.
    const [eventId, { notes }] = [...this.inside.tastings].find(([, tasting]) => tasting.notes.some(({ noteId }) => noteId === id)) ?? [null, { notes: [] }], note = notes.find(({ noteId }) => noteId === id);
    if (!eventId || !note || note.hidden) return false;
    if (note.accountId === account) return [...clubs.members.values()].some((one) => one.accountId === account && !one.closed && !one.disabled);
    return this.read(who, { view: "notes", eventId, pourId: note.pourId }).then(({ rows }) => rows.some(({ noteId }) => noteId === id), () => false);
  }

  /** What one line answers, and null where there is nothing to say. */
  async step(line: string): Promise<string | null> {
    const words = line.split(" "), [who, verb, a, b, c] = words, it = this.id(a), account = this.account(who)!, other = this.account(a)!, { clubs } = this;
    const club = (access: string) => ({ name: `Club ${a}`, about: null, area: null, access: access as ClubAccess });
    const aboutClub: Record<string, () => ClubsCommand> = {
      starts: () => ({ kind: "start_club", ...club(b) }), saves: () => ({ kind: "save_club", clubId: it, expectedVersion: this.inside.clubs.get(it)?.version ?? 1, ...club(b) }),
      joins: () => ({ kind: "join_club", clubId: it }), leaves: () => ({ kind: "leave_club", clubId: it }), closes: () => ({ kind: "close_club", clubId: it }),
      admits: () => ({ kind: "admit_person", clubId: this.id(b), memberId: it, from: (c ?? "none") as "none" }), removes: () => ({ kind: "remove_person", clubId: this.id(b), memberId: it, from: (c ?? "member") as "member" }),
      makes: () => ({ kind: "set_role", clubId: this.id(c), memberId: it, role: b as "member" }),
    };
    if (verb in aboutClub) {
      const result = value(await clubs.as(account).run({ version: 1, accountId: account, operationKey: this.newId(), command: aboutClub[verb]() }));
      if (verb === "starts") this.keep(a, result.clubId);
      return result.outcome;
    }
    const picked = (said: string) => (/\d$/.test(said) ? { pourId: this.id(said) } : { wine: { wineId: this.id(said.split("/")[0]), editionId: said.includes("/") ? this.id(said.split("/")[1]) : null } });
    const commands: Record<string, () => EventsCommand> = {
      plans: () => ({ kind: "plan_event", clubId: this.id(b), ...this.details(this.fresh(a), ["starts", ...words.slice(4)]) }),
      changes: () => ({ kind: "save_event", eventId: it, expectedVersion: Number(b), ...this.details(this.stored(it), words.slice(4)) }),
      cancels: () => ({ kind: "cancel_event", eventId: it }), comes: () => ({ kind: "answer_event", eventId: it, coming: true }), stays: () => ({ kind: "answer_event", eventId: it, coming: false }),
      keeps: () => ({ kind: "keep_out", eventId: this.id(b), memberId: it, out: true }), lets: () => ({ kind: "keep_out", eventId: this.id(b), memberId: it, out: false }),
      pours: () => ({ kind: "save_wines", eventId: it, expectedVersion: Number(b), wines: c === "-" ? [] : c.split("+").map(picked) }),
      shows: () => ({ kind: "show_wines", eventId: it, pourIds: b.split("+").map((one) => this.id(one)) }),
      notes: () => ({ kind: "save_note", eventId: this.id(eventOf(a)), pourId: it, halfStars: b === "-" ? null : Number(b), words: c ?? null }), unnotes: () => ({ kind: "delete_note", noteId: it }),
    };
    if (verb in commands) {
      const result = await this.run(who, commands[verb]());
      if (verb === "plans" && "eventId" in result) this.keep(a, result.eventId);
      if (verb === "notes" && result.kind === "save_note" && !this.isKnown(result.noteId)) this.keep(`${who}@${a}`, result.noteId);
      if (verb === "pours") for (const { pourId } of this.inside.tastings.get(it)!.pours) if (!this.isKnown(pourId)) this.keep(`${a}${[...this.known.keys()].filter((one) => new RegExp(`^${a}\\d+$`).test(one)).length + 1}`, pourId);
      return [result.outcome, ..."seat" in result ? [result.seat] : [], ..."eventVersion" in result ? [result.eventVersion] : []].join(" ");
    }
    switch (verb) {
      case "opens": {
        const { me, address, going, waiting, state, eventVersion, wines } = await this.read(who, { view: "event", eventId: it });
        return [me ? `${me.place}:${me.seat}` : "visitor", list(me?.can ?? []), address === null ? "nowhere" : "there", `${going}/${waiting}`, `${state}:${eventVersion}`,
          list(wines.map(({ pourId, wine, shownAt }) => `${this.name(pourId)}:${this.poured(wine)}${shownAt ? "" : "(covered)"}`))].join(" ");
      }
      case "guests": return list((await this.read(who, { view: "guests", eventId: it, list: b as "going" })).rows.map(({ person, canChange }) => `${this.person(person)}${canChange ? "*" : ""}`));
      case "reads": return list((await this.read(who, { view: "notes", eventId: this.id(eventOf(a)), pourId: it })).rows.map((row) => `${this.person(row.person)}${row.mine ? "*" : ""}:${row.words ?? ""}${row.halfStars ? `/${row.halfStars}` : ""}`));
      case "recalls": return list((await this.read(who, { view: "my_notes" })).rows.map((row) => `${this.name(row.pourId)}:${this.poured(row.wine)}:${row.title === null ? "?" : this.name(row.eventId)}:${row.words ?? ""}${row.halfStars ? `/${row.halfStars}` : ""}`));
      case "finds": return list((await this.read(who, { view: "club_events", clubId: it, when: b as "past" })).rows.map(({ eventId }) => this.name(eventId)));
      case "counts": return list((await this.read(who, { view: "my_events", when: a as "past" })).rows.map(({ event, seat }) => `${this.name(event.eventId)}:${seat}`));
      case "meets": return list((await this.read(who, { view: "wine_events", wine: this.id(a.split("/")[0]), ...(a.includes("/") ? { edition: this.id(a.split("/")[1]) } : {}) })).rows.map(({ pourId }) => this.name(pourId)));
      case "sees": return await this.sees(who, it, false) ? "yes" : "no";
      case "reports": return await this.sees(who, it, true) ? "yes" : "no";
      case "hears": return list([...new Set(clubs.eventNotices.filter(({ to }) => to === this.id(who)).map(({ kind, eventId }) => `${kind.slice(6)}:${this.name(eventId)}`))].sort());
      case "blocks": clubs.block(account, other); break;
      case "unblocks": clubs.unblock(account, other); break;
      case "is": Object.assign(clubs.members.get(this.id(who))!, CHANGES[a]); break;
      // Inbox takes the notices to a profile that closes along.
      case "goes": clubs.leaveTerroir(account); clubs.eventNotices = clubs.eventNotices.filter(({ to }) => to !== this.id(who)); break;
      case "returns": this.joins(who); break;
      case "hides": case "restores": this.hide(it, verb === "hides"); break;
      case "hours": this.time += Number(who) * HOUR; break;
      case "forget": clubs.eventNotices = []; break;
      case "switches": clubs.switches[a as "club_event"] = b === "on"; break;
      default: throw new Error(`no such line: ${line}`);
    }
    return null;
  }
  private hide(id: string, hidden: boolean) {
    if (this.inside.clubs.has(id)) this.clubs.hide(id, hidden);
    else if (this.inside.tastings.has(id)) this.clubs.hideEvent(id, hidden);
    else if (id === this.id("red")) for (const wine of [`${id} `, `${id} ${this.id("old")}`]) this.clubs.wines.delete(wine);
    else this.clubs.hideNote(id, hidden);
  }
}

/** `crowd c` as the suite's `pg_temp.lines` has it. */
const linesOf = (story: string) => story.split(/[;\n]/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
  const [first, club] = line.split(" ");
  return first !== "crowd" ? [line] : [`ana starts ${club} public`, ...["bo", "cy", "di", "eve"].map((who) => `${who} joins ${club}`), `ana makes bo organiser ${club}`, `bo makes bo organiser ${club}`, "all forget"];
});

it("finds the stories", () => { expect(stories.length).toBeGreaterThan(50); });

it.each(stories)("%s", async (_name, story) => {
  const stage = new Stage(), wanted = linesOf(story);
  let said: string[] = [];
  for (const line of wanted) {
    const [does, wants] = line.split(" = ");
    const answer = await stage.step(does).catch((error: unknown) => { if (error instanceof Refusal) return error.message; throw error; });
    said = [...said, wants === undefined && !/^[A-Z_]+$/.test(answer ?? "") ? line : `${does} = ${answer}`];
  }
  expect(said).toEqual(wanted);
});

const shapes = [...suite.slice(suite.indexOf("-- shapes\n"), suite.indexOf("-- end of shapes")).matchAll(/^ \('(command|query)','(.+)',(true|false)\)[,;]$/gm)]
  .map(([, what, json, fits]) => [what, json, fits === "true"] as const);

it("finds the shapes", () => { expect(shapes.length).toBe(suite.slice(suite.indexOf("-- shapes\n"), suite.indexOf("-- end of shapes")).split("\n").length - 3); });

it.each(shapes)("%s %s", (what, json, fits) => {
  expect((what === "command" ? eventsCommandSchema : eventsQuerySchema).safeParse(JSON.parse(json)).success).toBe(fits);
});

const times = [...suite.slice(suite.indexOf("-- times\n"), suite.indexOf("-- end of times")).matchAll(/^ \('([^']+)','([^']+)',(\d+),(?:null|'([^']+)'),(?:null|'([^']+)')\)[,;]$/gm)]
  .map(([, startsLocal, timeZone, minutes, startsAt, endsLocal]) => ({ startsLocal, timeZone, minutes: Number(minutes), startsAt, endsLocal }));

it("finds the times", () => { expect(times.length).toBe(suite.slice(suite.indexOf("-- times\n"), suite.indexOf("-- end of times")).split("\n").length - 3); });

it.each(times)("$startsLocal in $timeZone", ({ startsAt, endsLocal, ...wall }) => {
  const time = eventTimeOf(wall);
  if (startsAt) expect(time).toMatchObject({ startsAt, endsLocal });
  else expect(time).toBe("unclear");
});
