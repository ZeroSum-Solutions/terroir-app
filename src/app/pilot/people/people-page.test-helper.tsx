import { click, mount } from "@/test/render";
import PeoplePage from "./page";
import { button, fill, follow, member, send, server, yes, type Member } from "./people.test-helper";

/** What the tests of finding people and of the lists share. Ada is signed in. `prepare` gives her the people around her. */
export async function open<T>(prepare?: (ada: Member) => Promise<T>) {
  const ada = await member("ada", "Ada Example");
  const around = await prepare?.(ada) as T;
  server.account = ada.account;
  return { ada, around, page: await mount(await PeoplePage({ searchParams: Promise.resolve({}) })) };
}
export const rows = (page: Element, list: string) => [...page.querySelectorAll(`ul[aria-label="${list}"] > li`)];
export const names = (page: Element, list: string) => rows(page, list).map((row) => row.querySelector("a, p")!.textContent);
export const press = (page: Element, label: string) => click(page.querySelector(`button[aria-label^="${label} ("]`) ?? button(page, label));
export const passOn = (reply: () => Promise<Response>) => reply();
export const offline = async () => { throw new TypeError("offline"); };
export const losesAnswers = async (reply: () => Promise<Response>) => { await reply(); throw new TypeError("offline"); };
/** Reads who is here, and no list. */
export const noLists = async (reply: () => Promise<Response>) => { const answer = await reply(); return "people" in await answer.clone().json() ? offline() : answer; };
/** Bo and Ada follow each other, and Cy waits for a yes. */
export async function everyList(ada: Member) {
  const bo = await member("bo_example", "Bo Example", "everyone");
  await follow(ada, bo); await follow(bo, ada); await yes(ada, bo);
  const cy = await member("cy_example", "Cy Example");
  await follow(cy, ada);
  return { bo, cy };
}
export async function joined() {
  const me = await server.world.reader(server.account).read({ view: "me" });
  if (!me.ok || me.value.state !== "joined") throw new Error("Not joined");
  return me.value;
}
export const find = async (page: Element, handle: string) => { fill(page, { handle }); await send(page); };
