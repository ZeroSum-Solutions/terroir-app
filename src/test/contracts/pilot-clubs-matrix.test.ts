// The stories of clubs, once in SQL and once in the fake of the port. The stories are those that supabase/tests/0235_clubs.sql plays in the
// database, so a rule that changes on one side only fails here or there. What a line may say is in that file, at `pg_temp.step`.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { FakeClubs } from "@/domains/pilot/clubs/fake";
import { clubsCommandSchema, clubsQuerySchema, type ClubAccess, type ClubsAnswer, type ClubsCommand, type ClubsQuery, type ClubsRead } from "@/domains/pilot/clubs/port";
import type { Person } from "@/domains/pilot/people/port";

const suite = readFileSync("supabase/tests/0235_clubs.sql", "utf8");
const stories = [...suite.slice(suite.indexOf("-- stories\n"), suite.indexOf("-- end of stories")).matchAll(/\('((?:[^']|'')+)',\$s\$\n([^$]+)\$s\$\)/g)]
  .map(([, name, lines]) => [name.replaceAll("''", "'"), lines] as const);

const NAMES = ["ana", "bo", "cy", "di", "eve", "ned", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"];
const DAY = 86_400_000;
const CHANGES: Record<string, object> = {
  on: { disabled: false }, off: { disabled: true }, suspended: { suspended: true }, free: { suspended: false }, withdrawn: { consent: "withdrawn" }, given: { consent: "given" },
  outdated: { consent: "outdated" }, aged: { ageConfirmed: true }, unaged: { ageConfirmed: false }, only_me: { audience: "only_me" }, followers: { audience: "followers" }, everyone: { audience: "everyone" },
};

class Refusal extends Error {}
function value<T>(answer: ClubsAnswer<T>): T {
  if (!answer.ok) throw new Refusal(answer.refusal.replace("CLUBS_", ""));
  return answer.value;
}
const list = (some: readonly string[]) => some.join("+") || "-";

class Stage {
  private time = Date.parse("2026-12-26T12:00:00Z");
  private ids = 0;
  private readonly clubs = new FakeClubs(() => this.time, () => this.newId());
  /** People and clubs by name, the last id last. */
  private readonly known = new Map<string, string[]>();

  constructor() { for (const name of NAMES) this.joins(name); }

  private newId() { this.ids += 1; return `f2353000-0000-4000-8000-${String(this.ids).padStart(12, "0")}`; }
  private account(name: string) { return name === "visitor" ? null : `f2351000-0000-4000-8000-${String(NAMES.indexOf(name) + 1).padStart(12, "0")}`; }
  private keep(name: string, id: string) { this.known.set(name, [...this.known.get(name) ?? [], id]); return id; }
  private id(said = ""): string {
    const [name, old] = said.split(".");
    return this.known.get(name)?.at(old ? -2 : -1) ?? "f2359999-0000-4000-8000-000000000000";
  }
  private name(id: string) {
    const [name, ids] = [...this.known].find(([, all]) => all.includes(id))!;
    return ids.at(-1) === id ? name : `${name}.old`;
  }
  private joins(name: string) { this.clubs.join({ accountId: this.account(name)!, memberId: this.keep(name, this.newId()), handle: `${name}_clubs`, displayName: name }); }
  private person(person: Person) { return person.state === "former" ? "former" : `${this.name(person.memberId)}${person.state === "hidden" ? "?" : ""}`; }

  private async read<Q extends ClubsQuery>(who: string, query: Q): Promise<ClubsRead<Q["view"]>> { return value(await this.clubs.as(this.account(who)).read(query)); }
  private async run(who: string, command: ClubsCommand) {
    return value(await this.clubs.as(this.account(who)).run({ version: 1, accountId: this.account(who)!, operationKey: this.newId(), command }));
  }

  /** What one line answers, and null where there is nothing to say. */
  async step(line: string): Promise<string | null> {
    const [who, verb, a, b, c, d] = line.split(" "), clubId = this.id(a), person = { clubId: this.id(b), memberId: clubId };
    const words = (access: string, name = `Club ${a[0].toUpperCase()}${a.slice(1)}`) => ({ name, about: "One region a month.", area: "Porto", access: access as ClubAccess });
    const account = this.account(who)!, other = this.account(a)!, { clubs } = this;
    const commands: Record<string, () => ClubsCommand> = {
      starts: () => ({ kind: "start_club", ...words(b) }), saves: () => ({ kind: "save_club", clubId, expectedVersion: Number(b), ...words(c, d) }),
      joins: () => ({ kind: "join_club", clubId }), leaves: () => ({ kind: "leave_club", clubId }), closes: () => ({ kind: "close_club", clubId }),
      admits: () => ({ kind: "admit_person", ...person, from: (c ?? "none") as "none" }), removes: () => ({ kind: "remove_person", ...person, from: (c ?? "member") as "member" }),
      makes: () => ({ kind: "set_role", clubId: this.id(c), memberId: person.memberId, role: b as "member" }),
    };
    if (verb in commands) {
      const result = await this.run(who, commands[verb]());
      if (verb === "starts") this.keep(a, result.clubId);
      return [result.outcome, "place" in result ? result.place : "clubVersion" in result ? result.clubVersion : ""].join(" ").trim();
    }
    switch (verb) {
      case "looks": {
        const { me, organisers, members, clubVersion } = await this.read(who, { view: "club", clubId });
        return [me?.place ?? "visitor", list(me?.can ?? []), organisers ? list(organisers.map((one) => this.person(one))) : "nobody", members, clubVersion].join(" ");
      }
      case "counts": return list((await this.read(who, { view: "mine" })).rows.map((row) =>
        [`${this.name(row.clubId)}${row.club ? "" : "?"}`, row.place, list(row.can), ...(row.waiting === null ? [] : [row.waiting])].join(":")));
      case "lists": return list((await this.read(who, { view: "people", clubId, list: b as "members", ...(c ? { memberId: this.id(c) } : {}) })).rows.map((row) =>
        `${this.person(row.person)}${row.offered ? "*" : ""}${row.can.length > 0 ? `[${list(row.can)}]` : ""}`));
      case "finds": return list((await this.read(who, { view: "clubs", ...(a ? { text: a } : {}) })).rows.map((row) => this.name(row.clubId)));
      case "stands": return clubs.placeOf(account, clubId).place;
      case "sees": return clubs.sees(account, clubId) ? "yes" : "no";
      case "reports": return clubs.mayReport(account, clubId) ? "yes" : "no";
      case "hears": return list(clubs.notices.filter(({ to }) => to === this.id(who))
        .map(({ kind, clubId: about, by }) => [kind.slice(5), this.name(about), ...(by ? [this.name(by)] : [])].join(":")).sort());
      case "blocks": clubs.block(account, other); break;
      case "unblocks": clubs.unblock(account, other); break;
      case "is": Object.assign(clubs.members.get(this.id(who))!, CHANGES[a]); break;
      // Inbox takes the notices to a profile that closes along.
      case "goes": clubs.leaveTerroir(account); clubs.notices = clubs.notices.filter(({ to }) => to !== this.id(who)); break;
      case "returns": this.joins(who); break;
      case "hides": case "restores": clubs.hide(clubId, verb === "hides"); break;
      case "pass": this.time += Number(who) * DAY; break;
      case "forget": clubs.notices = []; break;
      case "switches": clubs.switches.club = a === "on"; break;
      default: throw new Error(`no such line: ${line}`);
    }
    return null;
  }
}

/** `crowd c request` as the suite's `pg_temp.lines` has it. */
const linesOf = (story: string) => story.split(/[;\n]/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
  const [first, club, access] = line.split(" ");
  return first !== "crowd" ? [line] : [`ana starts ${club} public`, `bo joins ${club}`, `cy joins ${club}`, `ana makes bo organiser ${club}`, `bo makes bo organiser ${club}`,
    "all forget", ...(access === "public" ? [] : [`ana saves ${club} 1 ${access}`])];
});

it("finds the stories", () => { expect(stories.length).toBeGreaterThan(60); });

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
  expect((what === "command" ? clubsCommandSchema : clubsQuerySchema).safeParse(JSON.parse(json)).success).toBe(fits);
});
