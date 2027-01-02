import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import { AddProducer } from "./add-producer";
import { nameProblem } from "./name-problem";
import ProducersPage from "./page";
import { alertText, comeBack, endTest, holdAnswers, leaves, lost, press, pretendProducers, refusal, run, settle, show, submit, text, type, type Who } from "./producers-test-helpers";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(), useRouter: () => router, useSearchParams: () => new URLSearchParams(window.location.search),
}));

let server: ReturnType<typeof pretendProducers>;
let ana: Who, bo: Who;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  [ana, bo] = [await server.world.join("ana_test"), await server.world.join("bo_test")];
});
afterEach(async () => { await endTest(); router.push.mockReset(); });

const add = async (name = "Bodega Ejemplo", country = "ES") => (await run(server.world, ana.accountId, { kind: "add_page", name, country })).pageId;
const open = (element: Parameters<typeof show>[1], who: Who | null = bo) => show(server, element, who);

describe("adding a producer", () => {
  const name = () => document.querySelector<HTMLInputElement>('input[name="name"]')!;
  const country = () => document.querySelector<HTMLSelectElement>('select[name="country"]')!;

  it("starts with what was looked for, names what is missing, and opens the new page", async () => {
    await open(<AddProducer start="Bodega Nueva" />);
    expect(name().value).toBe("Bodega Nueva");
    await submit();
    expect([text(), document.activeElement, server.sent]).toEqual([expect.stringContaining("Choose the country where they make the wine."), country(), []]);
    await type(name(), "…");
    await type(country(), "AR");
    await submit();
    expect([document.activeElement, name().getAttribute("aria-invalid"), server.sent]).toEqual([name(), "true", []]);
    await type(name(), " Bodega Nueva ");
    await submit();
    const { command } = server.sent[0];
    expect(command).toEqual({ kind: "add_page", name: "Bodega Nueva", country: "AR" });
    expect(router.push).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\/pilot\/producers\?id=[0-9a-f-]{36}$/));
  });

  it("opens from the directory with the name that was looked for", async () => {
    window.history.replaceState(null, "", "/pilot/producers?name=Bodega+Otra");
    await open(await ProducersPage({ searchParams: Promise.resolve({}) }));
    const [link, yours] = ["Add a missing producer", "Your producers"].map((words) => [...document.querySelectorAll("a")].find((one) => one.textContent === words)!.getAttribute("href")!);
    expect(yours).toBe("/pilot/producers/manage");
    await cleanup();
    window.history.replaceState(null, "", "/pilot/producers");
    await open(await ProducersPage({ searchParams: Promise.resolve(Object.fromEntries(new URL(link, "http://test").searchParams)) }));
    expect([document.querySelector("h1")?.textContent, name().value]).toEqual(["Add a producer", "Bodega Otra"]);
  });

  it("asks who is here after a refusal that puts it in doubt", async () => {
    await open(<AddProducer start="Bodega Nueva" />);
    await type(country(), "AR");
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/pilot/account").length, before = asked();
    server.nextSend = [refusal("ACCOUNT_CHANGED", 409, PRODUCER_REFUSALS.ACCOUNT_CHANGED.message)];
    await submit();
    expect([alertText(), asked() - before]).toEqual([PRODUCER_REFUSALS.ACCOUNT_CHANGED.message, 1]);
  });

  it("leads to the page that is already there", async () => {
    await add("Bodega Ejemplo", "AR");
    await open(<AddProducer start="BODEGA ejemplo" />);
    await type(country(), "AR");
    await submit();
    expect([alertText(), document.querySelector("form a")?.getAttribute("href")]).toEqual([PRODUCER_REFUSALS.PRODUCER_EXISTS.message, "/pilot/producers?name=BODEGA+ejemplo"]);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps what was typed while nobody can say who is signed in, and drops it for somebody else", async () => {
    await open(<AddProducer start="" />);
    await type(name(), "Bodega Nueva");
    server.accountDown = true;
    await comeBack();
    expect([alertText(), name().closest("[hidden]")]).toEqual(["We can’t show which account is signed in right now. Anything you typed is still here.", expect.anything()]);
    server.accountDown = false;
    await press("Try again");
    expect([name().value, name().closest("[hidden]")]).toEqual(["Bodega Nueva", null]);
    server.signedIn = ana.accountId;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(name().value).toBe("");
  });

  it("adds once, holds the page meanwhile, and leads nobody away who has left", async () => {
    await open(<AddProducer start="" />);
    expect(await leaves()).toBe(true);
    await type(name(), "Bodega Nueva");
    expect([await leaves(), text()]).toEqual([false, expect.stringContaining("This producer isn’t added yet.")]);
    await type(country(), "AR");
    await submit();
    expect([router.push.mock.calls.length, await leaves()]).toEqual([1, true]);
    await submit();
    expect([server.sent.length, alertText()]).toEqual([1, null]);
    await cleanup();
    await open(<AddProducer start="Bodega Otra" />);
    await type(country(), "AR");
    const go = holdAnswers();
    await submit();
    expect([name().readOnly, country().disabled, await leaves(), text()]).toEqual([true, true, false, expect.stringContaining("The producer is being added.")]);
    await cleanup();
    await go();
    expect([server.sent.length, router.push.mock.calls.length]).toEqual([2, 1]);
  });

  it("sends only the same words again while nobody knows if they were saved, and keeps nobody there", async () => {
    await open(<AddProducer start="Bodega Nueva" />);
    await type(country(), "AR");
    server.nextSend = ["lostAfter"];
    await submit();
    expect([name().readOnly, country().disabled, await leaves(), text()]).toEqual([true, true, true, expect.not.stringContaining("isn’t added yet")]);
    expect(document.querySelector("form a")?.getAttribute("href")).toBe("/pilot/producers?name=Bodega+Nueva");
    await submit();
    expect([server.sent.length, new Set(server.sent.map((request) => JSON.stringify(request))).size, router.push.mock.calls.length]).toEqual([2, 1, 1]);
  });

  const OFF = PRODUCER_REFUSALS.SETUP_ACTOR_DISABLED.message, FAILED = "The last try didn’t go through.";
  it.each([
    ["the end of the sign-in", () => new Response(null, { status: 401 }), PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message, PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message],
    ["an account that is turned off", () => refusal("SETUP_ACTOR_DISABLED", 403, OFF), OFF, FAILED],
    ["a refusal by the host", () => new Response("<html>", { status: 403 }), "Terroir didn’t accept this, so nothing was saved. Reload the page and try again.", FAILED],
  ])("lets nobody add another one when %s is all that the next try brings", async (_what, answer, alone, after) => {
    await open(<AddProducer start="Bodega Nueva" />);
    await type(country(), "AR");
    // By itself it is an answer: nothing was sent before.
    server.nextSend = [answer(), "lostAfter", answer()];
    await submit();
    expect([name().readOnly, alertText()]).toEqual([false, alone]);
    await submit();
    await submit();
    expect([name().readOnly, country().disabled, alertText(), text()]).toEqual([true, true, `We still don’t know if this was saved. ${after}`, expect.stringContaining("Until that is clear, you can’t change the words.")]);
    await submit();
    expect([new Set(server.sent.slice(1).map((request) => JSON.stringify(request))).size, router.push.mock.calls.length]).toEqual([1, 1]);
  });

  it("knows that nothing was added when the next try meets the limit, because the server looks for the first one before that", async () => {
    await open(<AddProducer start="Bodega Nueva" />);
    await type(country(), "AR");
    server.nextSend = [lost(), refusal("SAFETY_SLOW_DOWN", 429, "Try again later.")];
    await submit();
    await submit();
    expect([name().readOnly, country().disabled, alertText()]).toEqual([false, false, "Try again later."]);
  });

  it("shows somebody who hasn't joined where to join", async () => {
    server.nextSend = [refusal("PEOPLE_NOT_JOINED", 403, PRODUCER_REFUSALS.PEOPLE_NOT_JOINED.message)];
    await open(<AddProducer start="Bodega Nueva" />);
    await type(country(), "AR");
    await submit();
    expect([alertText(), document.querySelector("form a")?.getAttribute("href")]).toEqual([PRODUCER_REFUSALS.PEOPLE_NOT_JOINED.message, "/pilot/people/join"]);
  });

  it("says what is wrong with a name, and takes any kind of space", async () => {
    for (const typed of ["Château\u00a0Margaux", "Smith & Sons", "Terroir al Límit"]) expect(nameProblem(typed)).toBeNull();
    for (const typed of ["", " … ", "a".repeat(201)]) expect(nameProblem(typed)).toContain("with a letter or a number in it");
    for (const typed of ["Bodega “El Nido”", "Mas!", "Sons #1", "Terroir Support"]) expect(nameProblem(typed)).toContain("Leave out quotation marks");
    await open(<AddProducer start={"Château\u00a0Margaux"} />);
    await type(country(), "FR");
    await submit();
    expect(server.sent[0].command).toMatchObject({ name: "Château Margaux" });
  });
});
