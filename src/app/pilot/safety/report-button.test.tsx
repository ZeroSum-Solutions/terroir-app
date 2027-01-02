import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { REASONS, SAFETY_REFUSALS, type ReportedItem } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";

import { BlockButton } from "./block-button";
import { OpensCase, ReportButton } from "./report-button";
import { alertText, ana, bo, button, dialog, member, post, pretendSafety, tap, type } from "./safety-test-helpers";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const note = () => document.querySelector("textarea")!;
const choose = (reason: string) => click([...document.querySelectorAll("label")].find((label) => label.textContent === reason)!.querySelector("input")!);
const send = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const heading = () => document.querySelector("dialog h2")!;
async function open(item: ReportedItem = post, accountId: string | null = bo) {
  const page = await mount(<ReportButton item={item} accountId={accountId} />);
  if (accountId) await click(button("Report this"));
  return page;
}

describe("the report button", () => {
  it("shows nothing to a visitor", async () => {
    expect((await open(post, null)).innerHTML).toBe("");
  });

  it("sends the reason and the note, and says that it arrived", async () => {
    const server = pretendSafety();
    await open();
    expect(heading().textContent).toBe("Report this post");
    expect(document.activeElement).toBe(heading());
    for (const reason of Object.values(REASONS)) expect(dialog()!.textContent).toContain(reason);
    await choose(REASONS.harassment);
    await type(note(), " Every\tday. ");
    await send();
    expect(server.sent).toMatchObject([{ accountId: bo, command: { kind: "report", item: post, reason: "harassment", note: "Every day." } }]);
    expect(heading().textContent).toBe("Report sent");
    expect(document.activeElement).toBe(heading());
    await click(button("Close"));
    expect(dialog()).toBeNull();
    await click(button("Report this"));
    expect([note().value, document.querySelectorAll("input:checked").length]).toEqual(["", 0]);
  });

  it("says of a message that its writer may guess who reported it, and promises nothing more", async () => {
    const said = { kind: "message" as const, id: crypto.randomUUID() };
    pretendSafety().safety.put({ ...said, writer: member(ana), text: "Rude", insiders: [ana, bo] });
    await open(said);
    expect(dialog()!.textContent).toContain("We don’t tell the person who wrote it, but they may guess, most of all in a chat of two.");
    await choose(REASONS.harassment);
    await send();
    expect(dialog()!.textContent).toContain("the person who wrote it may guess");
    expect(dialog()!.textContent).not.toContain("Nobody is told");
  });

  it("asks for a reason first, and for words when the reason is something else", async () => {
    const server = pretendSafety();
    // As newer browsers do.
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => Promise.resolve() as unknown as void);
    await open();
    await send();
    expect([alertText(), document.activeElement]).toEqual(["Choose what is wrong first.", document.querySelector("input")]);
    await choose(REASONS.other);
    await type(note(), "   ");
    await send();
    expect([alertText(), document.activeElement]).toEqual(["Say what is wrong first.", note()]);
    expect(scrolled).toHaveBeenCalledTimes(2);
    expect(server.sent).toEqual([]);
  });

  it("takes no reason from the second half of a double tap on Send", async () => {
    pretendSafety();
    await open();
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    const reason = () => [...document.querySelectorAll("label")].find((label) => label.textContent === REASONS.minor)!;
    for (let tries = 0; tries < 2; tries++) {
      await send();
      await tap(reason());
      expect([alertText(), document.querySelectorAll("input:checked").length]).toEqual(["Choose what is wrong first.", 0]);
      clock.mockReturnValue(performance.now() + 500);
    }
    await tap(reason());
    expect([alertText(), document.querySelectorAll("input:checked").length]).toEqual([null, 1]);
  });

  it("says when an earlier report still waits, so nobody thinks that the new words arrived", async () => {
    pretendSafety();
    await open();
    for (const words of ["One", "Two"]) {
      if (!dialog()) await click(button("Report this"));
      await choose(REASONS.spam);
      await type(note(), words);
      await send();
      if (words === "One") await click(button("Close"));
    }
    expect(heading().textContent).toBe("You already reported this");
    expect(dialog()!.textContent).toContain("Nothing new was sent");
  });

  it("keeps what was typed after a lost answer, and sends it again under the same key", async () => {
    const server = pretendSafety();
    server.next.push("saved but lost");
    await open();
    await choose(REASONS.hate);
    await type(note(), "Please look.");
    await send();
    expect(alertText()).toContain("we don’t know if this was saved");
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    expect(note().value).toBe("Please look.");
    await send();
    expect(heading().textContent).toBe("Report sent");
    expect(server.sent[1]).toEqual(server.sent[0]);
  });

  it("starts afresh when it is opened again, with the words that were not sent", async () => {
    const server = pretendSafety();
    server.next = ["saved but lost"];
    await open();
    await send();
    await click(button("Not now"));
    await click(button("Report this"));
    expect(alertText()).toBeNull();
    await choose(REASONS.hate);
    await type(note(), "Please look.");
    await send();
    await click(button("Not now"));
    await click(button("Report this"));
    expect([note().value, alertText()]).toEqual(["Please look.", null]);
    await send();
    // An answer to the earlier press would say that this one was sent.
    expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
    expect(heading().textContent).toBe("You already reported this");
  });

  it("leads on to the case where a report opens it, also after one that was there already, and nowhere else", async () => {
    const way = () => [...document.querySelectorAll("dialog a")].map((link) => [link.textContent, link.getAttribute("href")]);
    pretendSafety();
    for (const [opens, title] of [[true, "Report sent"], [true, "You already reported this"], [false, "You already reported this"]] as const) {
      await mount(<OpensCase value={opens}><ReportButton item={post} accountId={bo} /></OpensCase>);
      await click(button("Report this"));
      expect(way()).toEqual([]);
      await choose(REASONS.spam);
      await send();
      expect([heading().textContent, way()]).toEqual([title, opens ? [["Open the case", `/pilot/safety/desk?kind=post&id=${post.id}`]] : []]);
      await cleanup();
    }
    await open();
    await choose(REASONS.spam);
    await send();
    expect(way()).toEqual([]);
  });

  it("sends the kind and the id only, whatever else the page's row holds", async () => {
    const server = pretendSafety();
    await open({ ...post, title: "Private" } as ReportedItem);
    await choose(REASONS.spam);
    await send();
    expect(server.sent[0].command).toEqual({ kind: "report", item: post, reason: "spam", note: null });
    expect(heading().textContent).toBe("Report sent");
  });

  it("uses a new key once the words have changed", async () => {
    const server = pretendSafety();
    server.next.push("lost");
    await open();
    await choose(REASONS.hate);
    await send();
    await type(note(), "More.");
    await send();
    expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
  });

  it("sends once however often it is pressed, and stays open until the answer is there", async () => {
    const server = pretendSafety();
    let answer!: (value: "lost") => void;
    server.next.push(new Promise((resolve) => { answer = resolve; }));
    await open();
    await choose(REASONS.spam);
    await send();
    await send();
    expect(button("Sending").disabled).toBe(true);
    await act(async () => { dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })); });
    // Some browsers close it anyway.
    await act(async () => dialog()!.close());
    expect(dialog()?.open).toBe(true);
    await act(async () => answer("lost"));
    expect(alertText()).toContain("we don’t know");
    expect(server.sent).toHaveLength(1);
    await act(async () => { dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expect(dialog()).toBeNull();
  });

  it("closes on a press that starts and ends on the backdrop, and not on one that started inside", async () => {
    pretendSafety();
    await open();
    const press = (from: Element, to: Element) => act(async () => {
      from.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      to.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await press(note(), dialog()!);
    expect(dialog()).not.toBeNull();
    await press(dialog()!, dialog()!);
    expect(dialog()).toBeNull();
  });

  it.each([["somebody else", ana, "ACCOUNT_CHANGED"], ["nobody", null, "SETUP_AUTH_REQUIRED"]] as const)("asks who is signed in when it turns out to be %s", async (_who, signedIn, code) => {
    pretendSafety(signedIn);
    const recheck = vi.fn();
    window.addEventListener("terroir:session-changed", recheck, { once: true });
    await open();
    await choose(REASONS.spam);
    await send();
    expect(alertText()).toBe(SAFETY_REFUSALS[code].message);
    expect(recheck).toHaveBeenCalledOnce();
  });

  it("drops one person's words when the page is somebody else's", async () => {
    pretendSafety();
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    const show = (accountId: string) => act(async () => root.render(<ReportButton item={{ kind: "member_profile", id: member(ana) }} accountId={accountId} />));
    await show(bo);
    await click(button("Report this profile"));
    await type(note(), "Private words");
    await show(ana);
    expect(dialog()).toBeNull();
    await click(button("Report this profile"));
    expect(note().value).toBe("");
    await act(async () => root.unmount());
  });

  it.each([
    ["nothing", null, true], ["the part of the page around it", "section", true], ["something else", "input", false],
  ] as const)("is what the browser gives the focus back to, when %s has it after the press", async (_, where, isOpener) => {
    pretendSafety();
    // What has the focus when a dialog opens gets it back when the dialog closes.
    let had: Element | null = null;
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
      had = document.activeElement;
      this.open = true;
    });
    const page = await mount(
      <section tabIndex={-1}>
        <input />
        <ReportButton item={post} accountId={bo} />
        <BlockButton memberId={member(ana)} accountId={bo} />
      </section>,
    );
    const place = where && page.querySelector<HTMLElement>(where);
    for (const name of ["Report this", "Block or mute"]) {
      if (place) place.focus(); else (document.activeElement as HTMLElement | null)?.blur();
      await click(button(name));
      expect(had).toBe(isOpener ? button(name) : place);
      await click(button("Not now"));
    }
  });

  it("tells the page what is typed and not sent, also after the sheet was closed, until it is sent", async () => {
    const server = pretendSafety(), onUnsent = vi.fn();
    const told = () => onUnsent.mock.calls.splice(0).map(([unsent]) => unsent);
    await mount(<ReportButton item={post} accountId={bo} onUnsent={onUnsent} />);
    await click(button("Report this"));
    await choose(REASONS.hate);
    await type(note(), "  ");
    // A reason is no words.
    expect(told()).toEqual([null]);
    await type(note(), " Rude words ");
    await click(button("Not now"));
    await click(button("Report this"));
    expect(told()).toEqual([{ words: "Rude words", isUnsure: false }]);
    const late = Promise.withResolvers<"saved but lost">(), slowDown = () => Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 });
    server.next = [slowDown(), late.promise, slowDown()];
    await send();
    expect(told()).toEqual([{ words: "Rude words", isUnsure: true }, { words: "Rude words", isUnsure: false }]);
    await send();
    expect(told()).toEqual([{ words: "Rude words", isUnsure: true }]);
    await act(async () => late.resolve("saved but lost"));
    // The refusal is about the second try. The first may have been saved.
    await type(note(), "Rude words, twice");
    await send();
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message);
    expect(told()).toEqual([{ words: "Rude words, twice", isUnsure: true }]);
    await send();
    // It says so on the sheet, which a page may take away before it was read.
    expect([heading().textContent, told()]).toEqual(["You already reported this", [{ words: "Rude words, twice", isUnsure: false }]]);
    await click(button("Close"));
    expect(told()).toEqual([null]);
    await click(button("Report this"));
    await type(note(), "Something new");
    expect(told()).toEqual([{ words: "Something new", isUnsure: false }]);
  });

  it.each(["the same report again", "another reason"])("doesn't tell the page that words weren't saved which may be the ones that wait: %s", async (next) => {
    const server = pretendSafety(), onUnsent = vi.fn();
    const told = () => onUnsent.mock.calls.splice(0).map(([unsent]) => unsent);
    await mount(<ReportButton item={post} accountId={bo} onUnsent={onUnsent} />);
    await click(button("Report this"));
    await choose(REASONS.hate);
    await type(note(), " Rude words ");
    server.next = ["saved but lost", "lost"];
    await send();
    if (next === "another reason") {
      await type(note(), "Other words");
      await send();
    }
    await click(button("Not now"));
    await click(button("Report this"));
    told();
    // Closing the sheet doesn't tell anybody what became of the first try.
    await type(note(), "More words");
    await type(note(), "Rude words");
    expect(told()).toEqual([{ words: "More words", isUnsure: true }, { words: "Rude words", isUnsure: true }]);
    if (next === "another reason") await choose(REASONS.spam);
    server.next = [];
    await send();
    expect([heading().textContent, told()]).toEqual(["You already reported this", []]);
    await click(button("Close"));
    await click(button("Report this"));
    await type(note(), "Something new");
    expect(told()).toEqual([null, { words: "Something new", isUnsure: false }]);
  });

  it("leaves the page with the note that goes with the button, and tells the next reader's page of none", async () => {
    const server = pretendSafety();
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(document.body.appendChild(document.createElement("div"))), [first, onUnsent] = [vi.fn(), vi.fn()];
    const show = (accountId: string | null, tell = onUnsent) => act(async () => root.render(<ReportButton item={post} accountId={accountId} onUnsent={tell} />));
    await show(bo, first);
    await click(button("Report this"));
    // A page may give another function each time it is drawn. That alone is no news.
    await show(bo);
    expect([first.mock.calls, onUnsent.mock.calls]).toEqual([[[null]], []]);
    await type(note(), "Private words");
    await show(null);
    expect(onUnsent).toHaveBeenLastCalledWith({ words: "Private words", isUnsure: false });
    await show(ana);
    expect(onUnsent).toHaveBeenLastCalledWith(null);
    await show(bo);
    onUnsent.mockClear();
    await click(button("Report this"));
    await choose(REASONS.hate);
    server.next = ["lost"];
    await send();
    expect([alertText(), onUnsent.mock.calls]).toEqual([expect.stringContaining("we don’t know if this was saved"), []]);
    await type(note(), "Sent words");
    await send();
    expect([heading().textContent, onUnsent.mock.lastCall]).toEqual(["Report sent", [null]]);
    await act(async () => root.unmount());
  });
});
