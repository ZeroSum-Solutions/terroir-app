import { act } from "react";

import type { ClubsRead } from "@/domains/pilot/clubs/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import { ana, bo, goTo, member, router, settle, uuid, type pretendClubs } from "../clubs-test-helpers";
import { ClubScreen } from "./club-screen";

/** Where the page asked to go. */
export const went = () => [...router.replace.mock.calls.map(([href]) => `replace ${href}`), ...router.push.mock.calls.map(([href]) => href)];
/** The router goes where it is told. */
export const follow = () => router.replace.mockImplementation((href: string) => goTo(href));
export async function open(query = "") {
  goTo(`/pilot/clubs/club${query && `?${query}`}`);
  const page = await mount(<ClubScreen />);
  await settle();
  return page;
}
export const edit = (clubId: string) => open(`id=${clubId}&show=edit`);
/** Goes to another part of the app, or comes back from it, without the page being loaded again. */
export const go = async (query: string) => { await act(async () => goTo(`/pilot/clubs/club?${query}`)); await settle(); };
/** Presses a link inside the app. False when the page asks first. */
export async function leave(to = "/pilot/wines") { let allowed = true; await act(async () => { allowed = requestWorkspaceNavigation(to); }); return allowed; }

export const field = (name: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
export const access = (value: string) => document.querySelector<HTMLInputElement>(`[name="access"][value="${value}"]`)!;
export const values = () => [field("name").value, field("area").value, field("about").value, document.querySelector<HTMLInputElement>('[name="access"]:checked')?.value];
const changed = (one: HTMLElement) => { one.dispatchEvent(new Event("input", { bubbles: true })); };
export const type = (name: string, text: string) => { field(name).value = text; changed(field(name)); };
export const choose = (value: string) => { access(value).checked = true; changed(access(value)); };
/** Everything in the form that can still be typed in or chosen. */
export const openFields = () => [...document.querySelectorAll("form input, form textarea")].filter((one) => !one.matches(":disabled") && !one.closest("fieldset[disabled]"));
/** What the page says of the words that it kept. */
export const BEFORE = "You typed these words before. Photos aren’t kept, so check them too.";
export const beforeWords = () => document.querySelector("form > div:first-child > p")?.textContent ?? null;

type Server = ReturnType<typeof pretendClubs>;
export async function stored({ clubs }: Server, clubId: string): Promise<ClubsRead<"club"> | null> { const club = await clubs.as(ana).read({ view: "club", clubId }); return club.ok ? club.value : null; }
/** The names of Ana's clubs, the latest first. */
export async function namesOf({ clubs }: Server) { const found = await clubs.as(ana).read({ view: "mine" }); return found.ok ? found.value.rows.map(({ club }) => club?.name) : []; }
/** Bo runs the club too. */
export async function organiserToo({ run }: Server, clubId: string) {
  await run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
  await run(bo, { kind: "join_club", clubId });
  for (const by of [ana, bo]) await run(by, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
}
/** Ana's club has one photo. */
export async function withPhoto(server: Server, clubId: string) {
  const photo = { mediaId: uuid(801), description: "A table" };
  server.clubs.photos.set(photo.mediaId, { accountId: ana, width: 40, height: 30 });
  await server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Tuesday Tasters", about: "Old words", area: "Porto", access: "request", photos: { photos: [photo], shown: [] } });
  return photo;
}
