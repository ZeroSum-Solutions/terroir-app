import { act, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { SafetySheet } from "../safety/safety-sheet";
import { useFocusHome } from "./use-focus-home";
import { WhileSignedIn } from "./while-signed-in";

const accountId = "00000000-0000-4000-8000-000000000001";
let down = false, out = false;
beforeEach(() => {
  down = out = false;
  vi.stubGlobal("fetch", vi.fn(async () => (down ? new Response("<html>", { status: 502 }) : out ? Response.json({ message: "Sign in again." }, { status: 401 }) : Response.json({ accountId, email: null }))));
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
const comeBack = async (answers: boolean) => { down = !answers; await act(async () => requestPilotVisibilityCheck()); await settle(); };
const buttons = () => [...document.querySelectorAll("button")].map((one) => one.textContent);

it("moves an open sheet aside while nobody can say who is here, and brings the same one back", async () => {
  await mount(<WhileSignedIn why="Sign in.">{() => <SafetySheet title="A question" onClose={() => undefined}><p>Words</p></SafetySheet>}</WhileSignedIn>);
  await settle();
  const dialog = document.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  await comeBack(false);
  expect([dialog.isConnected, dialog.open, dialog.closest("[hidden]") !== null]).toEqual([true, false, true]);
  await comeBack(true);
  expect([document.querySelector("dialog") === dialog, dialog.open, dialog.closest("[hidden]")]).toEqual([true, true, null]);
});

it("offers to clear what was typed only on a page that is a form", async () => {
  for (const typing of [false, true]) {
    await cleanup();
    down = false;
    await mount(<WhileSignedIn typing={typing} why="Sign in.">{() => <p>Words</p>}</WhileSignedIn>);
    await settle();
    await comeBack(false);
    expect(buttons()).toEqual(typing ? ["Try again", "Clear what I typed"] : ["Try again"]);
  }
});

it("keeps nothing of somebody who was signed out, also when the next check gets no answer", async () => {
  await mount(<WhileSignedIn typing why="Sign in.">{() => <p>Words</p>}</WhileSignedIn>);
  await settle();
  out = true;
  await comeBack(true);
  expect(document.body.textContent).toContain("You’re signed out");
  await comeBack(false);
  expect([document.body.textContent!.includes("Words"), buttons()]).toEqual([false, ["Try again"]]);
});

it("still finds the focus a place when a sheet has come back and its row then goes", async () => {
  // The browser gives the focus back to the part around the page, because the button was hidden with it.
  const afterwards = () => document.querySelector("dialog")!.closest<HTMLElement>('div[tabindex="-1"]')!.focus();
  function Rows() {
    const [there, setThere] = useState(true), [open, setOpen] = useState(false);
    const keep = useFocusHome(() => document.querySelector("h2"));
    return (
      <div onFocusCapture={keep}>
        <h2 tabIndex={-1}>Rows</h2>
        {there ? <button onClick={() => setOpen(true)}>Open</button> : null}
        {open ? <SafetySheet title="A question" onClose={() => setOpen(false)}><button onClick={() => { afterwards(); setOpen(false); setThere(false); }}>Do it</button></SafetySheet> : null}
      </div>
    );
  }
  await mount(<WhileSignedIn why="Sign in.">{() => <Rows />}</WhileSignedIn>);
  await settle();
  const opener = document.querySelector("button")!;
  opener.focus();
  await click(opener);
  await comeBack(false);
  await comeBack(true);
  await click([...document.querySelectorAll("button")].find((one) => one.textContent === "Do it")!);
  expect(document.activeElement?.tagName).toBe("H2");
});
