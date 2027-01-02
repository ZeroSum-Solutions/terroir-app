// The stories of clubs' rooms, once in SQL and once in Inbox's version in memory. The stories are those that supabase/tests/0247_club_rooms.sql plays in the
// database, so a rule that changes on one side only fails here or there. What a line may say is in that file, at `pg_temp.step`.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createInboxWorld, type InboxWorld } from "@/domains/pilot/inbox/fake";
import { hands, type Hands } from "@/domains/pilot/inbox/fake-hands";
import type { InboxRead, Message, RoomMessage } from "@/domains/pilot/inbox/port";
import type { Person } from "@/domains/pilot/people/port";

const suite = readFileSync("supabase/tests/0247_club_rooms.sql", "utf8");
const stories = [...suite.slice(suite.indexOf("-- stories\n"), suite.indexOf("-- end of stories")).matchAll(/\('((?:[^']|'')+)',\$s\$\n([^$]+)\$s\$\)/g)]
  .map(([, name, lines]) => [name.replaceAll("''", "'"), lines] as const);

const NOTHING = "f2479999-0000-4000-8000-000000000000";
const CHANGES: Record<string, Parameters<InboxWorld["set"]>[1]> = {
  on: { turnedOff: false }, off: { turnedOff: true }, suspended: { suspended: true }, free: { suspended: false }, unnamed: { nameHidden: true }, named: { nameHidden: false },
  withdrawn: { consent: "withdrawn" }, given: { consent: "given" }, aged: { ageConfirmed: true }, unaged: { ageConfirmed: false },
};
const list = (some: readonly string[]) => some.join("+") || "-";
const words = (message: Message | RoomMessage | null) => (message?.state === "shown" ? message.text : message?.state);

class Stage {
  private readonly world = createInboxWorld();
  /** Everything by name, the last id last. */
  private readonly known = new Map<string, string[]>();
  private readonly people = new Map<string, Hands[]>();
  private readonly rooms = new Map<string, string>();
  private readonly times = new Map<string, string>();

  private keep(name: string, id: string) { this.known.set(name, [...this.known.get(name) ?? [], id]); }
  private id(name = "") { return this.known.get(name)?.at(-1) ?? NOTHING; }
  private room(club: string) { return this.rooms.get(club) ?? NOTHING; }
  private name(id: string) {
    const [name, ids] = [...this.known].find(([, all]) => all.includes(id))!;
    return ids.at(-1) === id ? name : `${name}.old`;
  }
  private person(person: Person) { return person.state === "former" ? "former" : `${this.name(person.memberId)}${person.state === "hidden" ? "?" : ""}`; }
  private async who(name: string): Promise<Hands> { return this.people.get(name)?.at(-1) ?? this.joins(name); }
  private async joins(name: string): Promise<Hands> {
    const before = this.people.get(name) ?? [];
    const who = hands(this.world, await this.world.join({ accountId: before.at(-1)?.accountId, displayName: name }));
    this.people.set(name, [...before, who]);
    this.keep(name, who.memberId);
    return who;
  }
  async start() { for (const name of ["ana", "bo", "cy", "di", "eve", "ned"]) await this.joins(name); }

  private wrote(text: string, { messageId, at, state }: Awaited<ReturnType<Hands["tell"]>>) {
    this.keep(text, messageId);
    this.times.set(at, text);
    return state;
  }
  private listed({ other, last, state, unread }: InboxRead<"chats">["rows"][number]) {
    const name = other.state === "club" ? this.name(other.clubId) : "pageId" in other || other.state === "page" ? "page" : this.person(other as Person);
    return [name, words(last), state, unread].join(":");
  }

  /** What one line answers, and null where there is nothing to say. */
  async step(line: string): Promise<string | null> {
    const [name, verb, a, b] = line.split(" "), { world } = this;
    if (verb === "days") { await world.later(24 * Number(name)); return null; }
    if (verb === "switches") { await world.switchOn(b === "on"); return null; }
    const who = await this.who(name), it = this.id(a), room = this.room(a);
    switch (verb) {
      case "starts": {
        const clubId = await world.startClub(who, `Club ${a}`);
        this.keep(a, clubId);
        this.rooms.set(a, (await who.room(clubId)).chatId);
        return null;
      }
      case "enters": await world.enterClub(it, who); return null;
      case "leaves": await world.leaveClub(it, who); return null;
      case "removes": await world.leaveClub(this.id(b), await this.who(a), "others"); return null;
      case "closes": await world.closeClub(it); return null;
      case "tells": return this.wrote(b, await who.tell(room, b));
      case "retells": return this.wrote(b, await who.run({ kind: "send", to: { kind: "room", chatId: room, from: this.people.get(name)!.at(-2)!.memberId }, text: b, wine: null, photos: [] }));
      case "writes": return this.wrote(b, await who.write(await this.who(a), b));
      case "accepts": return (await who.accept((await who.read({ view: "requests" })).rows[0].chatId)).outcome;
      case "sees": return (await who.see(room, this.id(b))).outcome;
      case "drops": return (await who.drop(it)).outcome;
      case "looks": {
        const { state, unread, at } = await who.room(it);
        return [state, unread, this.times.get(at) ?? "start"].join(" ");
      }
      case "reads": return list((await who.chat(room)).messages.map((message) => `${this.person((message as RoomMessage).by)}${message.mine ? "*" : ""}:${words(message)}`));
      case "lists": return list((await who.read({ view: "chats" })).rows.map((row) => this.listed(row)));
      case "counts": return (await who.counts()).slice(0, 2).join("/");
      case "gets": return list((await who.read({ view: "received" })).rows.map(({ messageId, memberId }) => `${this.name(messageId)}:${memberId === null ? "former" : this.name(memberId)}`));
      case "recalls": return list((await who.read({ view: "records" })).messages.map(({ text }) => `${text}`));
      case "blocks": case "unblocks": await world.block(who, await this.who(a), verb === "blocks"); return null;
      case "mutes": case "unmutes": await world.mute(who, await this.who(a), verb === "mutes"); return null;
      case "is": await world.set(who.accountId, CHANGES[a]); return null;
      case "goes": await world.close(who.accountId); return null;
      case "returns": await this.joins(name); return null;
      case "hides": case "restores": await world.hide(it, verb === "hides"); return null;
      default: throw new Error(`no such line: ${line}`);
    }
  }
}

it("finds the stories", () => { expect(stories.length).toBeGreaterThan(30); });

it.each(stories)("%s", async (_name, story) => {
  const stage = new Stage(), wanted = story.split(/[;\n]/).map((line) => line.trim()).filter(Boolean);
  await stage.start();
  let said: string[] = [];
  for (const line of wanted) {
    const [does, wants] = line.split(" = ");
    const answer = await stage.step(does).catch((error: unknown) => { if (error instanceof Error && /^[A-Z]+(_[A-Z]+)+$/.test(error.message)) return error.message.replace("INBOX_", ""); throw error; });
    said = [...said, wants === undefined && !/^[A-Z_]+$/.test(answer ?? "") ? line : `${does} = ${answer}`];
  }
  expect(said).toEqual(wanted);
});
