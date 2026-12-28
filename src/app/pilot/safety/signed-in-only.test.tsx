import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { SafetySheet } from "./safety-sheet";
import { SignedInOnly } from "./signed-in-only";

const accountId = "00000000-0000-4000-8000-000000000001";
let down = false;
beforeEach(() => {
  down = false;
  vi.stubGlobal("fetch", vi.fn(async () => (down ? new Response("<html>", { status: 502 }) : Response.json({ accountId, email: null }))));
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const sheet = <SafetySheet title="A question" onClose={() => undefined}><p>Words</p></SafetySheet>;

it("moves an open sheet aside while nobody can say who is here, only where that was asked for", async () => {
  for (const sheetsAside of [undefined, true]) {
    down = false;
    await cleanup();
    await mount(<SignedInOnly why="Sign in." sheetsAside={sheetsAside}>{() => sheet}</SignedInOnly>);
    await settle();
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    down = true;
    await comeBack();
    expect([dialog.isConnected, dialog.open]).toEqual([true, !sheetsAside]);
    down = false;
    await comeBack();
    expect([document.querySelector("dialog") === dialog, dialog.open]).toEqual([true, true]);
  }
});
