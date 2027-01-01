import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { REASONS } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { ReportButton } from "./report-button";
import { bo, button, dialog, post, pretendSafety, settle, tap, type } from "./safety-test-helpers";
import { SignedInOnly } from "./signed-in-only";

const NOTE = "An invented note";
let server: ReturnType<typeof pretendSafety>;
/** The sheets that take every press. The test page doesn't tell them from others that are open, and a browser does. */
let modal: Set<Element>;
/** What had the focus when the last one opened. A browser gives it back to that when the sheet closes. */
let before: Element | null;
beforeEach(() => {
  server = pretendSafety(bo);
  modal = new Set();
  const { showModal, close } = HTMLDialogElement.prototype;
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    if (this.open) throw new DOMException("It can't be opened.", "InvalidStateError");
    modal.add(this);
    before = document.activeElement;
    showModal.call(this);
  });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { modal.delete(this); close.call(this); });
});
afterEach(async () => { await cleanup(); window.dispatchEvent(new Event("terroir:session-changed")); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const note = () => document.querySelector<HTMLTextAreaElement>("dialog[open] textarea");
/** Somebody writes a report on a page that only signed-in people see. */
async function writeReport() {
  const page = await mount(<SignedInOnly why="Sign in to read this.">{(accountId) => <ReportButton item={post} accountId={accountId} />}</SignedInOnly>);
  await settle();
  await click(button("Report"));
  await type(note()!, NOTE);
  // The button that sends it has the focus, which a second Enter on "Try again" mustn't press later.
  button("Send report").focus();
  return page;
}
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const noAnswer = () => new Response(null, { status: 502 });
const again = async () => { button("Try again").focus(); await click(button("Try again")); await settle(); };

it("leaves the way on free while nobody can say who is here, and then goes on in the open sheet as it was", async () => {
  const page = await writeReport();
  for (const ask of [comeBack, again, again]) {
    server.account = noAnswer();
    await ask();
    expect([modal.size, page.textContent?.includes("We can’t show which account is signed in right now.")]).toEqual([0, true]);
    // Somebody who would take away what is around the sheet still finds it open.
    expect(note()?.value).toBe(NOTE);
  }
  server.account = null;
  await again();
  expect([modal.has(dialog()!), note()?.value, document.activeElement, before]).toEqual([true, NOTE, document.querySelector("dialog h2"), button("Report")]);
  // A check that gets its answer leaves the sheet where it is.
  const opened = vi.mocked(HTMLDialogElement.prototype.showModal).mock.calls.length;
  await comeBack();
  expect([modal.has(dialog()!), opened, vi.mocked(HTMLDialogElement.prototype.showModal).mock.calls.length]).toEqual([true, 2, 2]);
  // From here on the sheet is told again.
  await act(async () => dialog()!.close());
  expect(dialog()).toBeNull();
});

it("takes no second half of a double tap on the button that asked again", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
  await writeReport();
  server.account = noAnswer();
  await comeBack();
  clock.mockReturnValue(performance.now() + 500);
  server.account = null;
  await again();
  const reason = document.querySelector<HTMLInputElement>("dialog input[type=radio]")!;
  await tap(reason);
  expect([modal.has(dialog()!), reason.checked]).toEqual([true, false]);
  clock.mockReturnValue(performance.now() + 500);
  await tap(reason);
  expect(reason.checked).toBe(true);
});

it("shows the answer to a report that was being sent meanwhile", async () => {
  await writeReport();
  const late = Promise.withResolvers<undefined>();
  server.next = [late.promise as Promise<never>];
  await act(async () => { [...document.querySelectorAll("label")].find((one) => one.textContent === REASONS.hate)!.querySelector("input")!.click(); });
  await click(button("Send report"));
  server.account = noAnswer();
  await comeBack();
  await act(async () => late.resolve(undefined));
  await settle();
  expect([modal.size, dialog()?.open]).toEqual([0, true]);
  server.account = null;
  await again();
  expect([modal.has(dialog()!), dialog()?.textContent?.startsWith("Report sent")]).toEqual([true, true]);
});
