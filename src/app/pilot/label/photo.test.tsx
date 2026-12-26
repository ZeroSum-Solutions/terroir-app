// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LABEL_REFUSALS } from "@/domains/pilot/label/port";
import { MEDIA_MAX_BYTES, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click } from "@/test/render";
import { ANN, BEN, comeBack, installLabelServer, lost, openScan, refused, server, settle } from "./label.test-helper";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const READ = "Domaine Fictif Les Terrasses 2019";
const NO_ANSWER = "We didn’t get an answer for this photo. Try again, or type the name.";
const CHANGED = "The account on this device changed, so this page started over.";
/** A photo that is never answered, and whether it was stopped. */
const waiting = () => {
  const sent = { stopped: false };
  server.between = ({ photo }, signal) => (photo ? new Promise((_, reject) => signal.addEventListener("abort", () => { sent.stopped = true; reject(signal.reason); })) : null);
  return sent;
};
installLabelServer();
beforeEach(() => {
  replace.mockClear();
  server.reading = { state: "read", text: "Domaine Fictif\nLes Terrasses 2019" };
});

describe("a photo", () => {
  it("puts its words in the field and looks them up, and goes without its file name", async () => {
    const scan = await openScan();
    await scan.choose();
    expect(server.photos).toEqual([{ accountId: ANN, name: "photo", type: "image/jpeg" }]);
    expect(vi.mocked(fetch).mock.calls.at(-2)).toEqual(["/api/pilot/label", expect.objectContaining({ method: "POST", cache: "no-store", redirect: "error" })]);
    expect([scan.field().value, server.asked]).toEqual([READ, ["—", READ]]);
    expect(scan.rows()[0]).toEqual(["Likely", "Les Terrasses"]);
    expect(scan.status()).toBe("3 wines could be it. Check the words that we read, and correct them if you need to.");
    // Or the same photo could not be chosen a second time.
    expect(scan.chooser().files).toHaveLength(0);
    await scan.find("Garnacha");
    expect(scan.status()).toBe("1 wine could be it.");
  });

  it("says in the app's own words why it couldn't be read, beside the button, and keeps what was typed", async () => {
    const scan = await openScan();
    await scan.type("Fictif");
    for (const [answer, words] of [
      [() => refused("LABEL_UNREADABLE", 422), LABEL_REFUSALS.LABEL_UNREADABLE.message], [() => refused("LABEL_SEVERAL", 422), LABEL_REFUSALS.LABEL_SEVERAL.message],
      [() => refused("MEDIA_FILE_HEIC", 422), MEDIA_REFUSALS.MEDIA_FILE_HEIC.message], [() => refused("SAFETY_SLOW_DOWN", 429), SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message],
      [() => refused("SAFETY_SUSPENDED"), SAFETY_REFUSALS.SAFETY_SUSPENDED.message], [lost, NO_ANSWER], [() => refused("other", 500), NO_ANSWER],
      [() => Response.json({ version: 1, words: "" }), NO_ANSWER], [() => new Response("<html>"), NO_ANSWER],
    ] as const) {
      server.between = answer;
      await scan.choose();
      expect([scan.alert(), scan.field().value, scan.status()]).toEqual([words, "Fictif", ""]);
    }
    expect(scan.chooser().compareDocumentPosition(scan.seen("[role=alert]")[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scan.seen("[role=alert]")[0].compareDocumentPosition(scan.field()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("isn't sent when it is empty or too large, and each time that is said by a new line", async () => {
    const scan = await openScan();
    const lines = [];
    for (const size of [0, 0, MEDIA_MAX_BYTES + 1]) {
      const file = new File(["x"], "a.jpg");
      Object.defineProperty(file, "size", { value: size });
      await scan.choose(file);
      lines[lines.length] = scan.seen("[role=alert]")[0];
    }
    expect(lines.map((line) => line.textContent)).toEqual([MEDIA_REFUSALS.MEDIA_FILE_NOT_PHOTO, MEDIA_REFUSALS.MEDIA_FILE_NOT_PHOTO, MEDIA_REFUSALS.MEDIA_FILE_TOO_LARGE].map(({ message }) => message));
    expect(lines[1]).not.toBe(lines[0]);
    expect(server.photos).toEqual([]);
  });

  it("can be stopped, by the button or by typing, and its words never come back over what was typed", async () => {
    const scan = await openScan();
    const first = waiting();
    await click(scan.button("Find wines"));
    expect(scan.alert()).toBe("Type some words from the label first.");
    await scan.choose();
    // The photo is an answer to that.
    expect([scan.alert(), scan.field().getAttribute("aria-invalid")]).toEqual([null, null]);
    expect(scan.status()).toMatch(/^Reading the photo\. Keep this page open/);
    const pressed = new MouseEvent("click", { bubbles: true, cancelable: true });
    scan.chooser().dispatchEvent(pressed);
    expect([pressed.defaultPrevented, scan.chooser().getAttribute("aria-disabled")]).toEqual([true, "true"]);
    await scan.type("Ninguna");
    expect([scan.status(), first.stopped, scan.field().value]).toEqual(["", true, "Ninguna"]);
    const second = waiting();
    await scan.choose();
    scan.button("Stop").focus();
    await click(scan.button("Stop"));
    expect([scan.status(), scan.alert(), second.stopped, document.activeElement === scan.chooser()]).toEqual(["", null, true, true]);
  });

  it("leaves the focus beside it when Stop goes with the answer, and elsewhere where it was", async () => {
    const scan = await openScan();
    let answer = (_: Response) => {};
    server.between = ({ photo }) => (photo ? new Promise((resolve) => { answer = resolve; }) : null);
    for (const [place, after] of [[() => scan.button("Stop"), scan.chooser], [scan.field, scan.field]] as const) {
      await scan.choose();
      place().focus();
      answer(refused("LABEL_UNREADABLE", 422));
      await settle();
      expect(document.activeElement).toBe(after());
    }
  });

  it("is given up after six minutes, not before, and when the page goes", async () => {
    const scan = await openScan();
    vi.useFakeTimers();
    waiting();
    await scan.choose();
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60_000 - 1); });
    expect(scan.alert()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(scan.alert()).toBe(NO_ANSWER);
    const last = waiting();
    await scan.choose();
    await cleanup();
    expect([last.stopped, vi.getTimerCount()]).toEqual([true, 0]);
  });

  it("leads to what is missing when the person may not have one read", async () => {
    const scan = await openScan();
    for (const [change, links] of [
      [{ joined: false }, [["Finish joining", "/pilot/people/join"]]], [{ ageConfirmed: false }, [["Open your profile", "/pilot/people/me"]]],
      [{ consented: false }, [["Open your profile", "/pilot/people/me"]]], [{ turnedOff: true }, [["Open your account", "/pilot/account"]]], [{ suspended: true }, []],
    ] as const) {
      server.accounts = [{ accountId: ANN, ...change }];
      await scan.choose();
      expect(scan.alert()).toMatch(/^[A-Z].*\.$/);
      expect(scan.alert()).not.toMatch(/saved|server/i);
      expect(scan.links()).toEqual(links);
    }
  });
});

describe("who can have a photo read", () => {
  it("is nobody while no reader is set up, also when that changes, and a visitor is asked to sign in", async () => {
    const scan = await openScan();
    server.reading = null;
    await scan.choose();
    // Said to the person whose photo it was, once.
    expect([scan.chooser(), scan.alert(), document.activeElement?.textContent]).toEqual([null, ...Array(2).fill(LABEL_REFUSALS.LABEL_READER_OFF.message)]);
    await cleanup();
    Object.assign(server, { signedIn: null, reading: { state: "unreadable" } });
    const visitor = await openScan();
    expect([visitor.chooser(), visitor.links()]).toEqual([null, [["Sign in", "/login?next=%2Fpilot%2Flabel"]]]);
  });

  it("is the person of the page: for somebody else the page starts over, says why, and then sends for them", async () => {
    const scan = await openScan();
    await scan.type("Fictif");
    server.signedIn = BEN;
    await scan.choose();
    expect([scan.alert(), scan.field().value, scan.rows(), server.asked]).toEqual([CHANGED, "", [], ["—", "—", "—"]]);
    await scan.choose();
    expect(server.photos.map(({ accountId }) => accountId)).toEqual([ANN, BEN]);
    expect([scan.alert(), scan.field().value]).toEqual([null, READ]);
  });

  it("is told when the sign-in ended, with the way back in", async () => {
    const scan = await openScan();
    server.between = ({ photo }) => (photo ? refused("SETUP_AUTH_REQUIRED", 401) : null);
    await scan.choose();
    expect([scan.alert(), scan.links()]).toEqual([LABEL_REFUSALS.SETUP_AUTH_REQUIRED.message, [["Sign in", "/login?next=%2Fpilot%2Flabel"]]]);
    server.between = ({ photo }) => (photo ? refused("SETUP_AUTH_REQUIRED", 401) : refused("age_needed"));
    await scan.choose();
    expect(scan.alert()).toMatch(/^We can’t tell any more that you are 21 or older/);
    expect(replace).not.toHaveBeenCalled();
  });

  it("keeps the photo going through a return to the tab, as after taking it, and loses it when somebody else is here", async () => {
    const scan = await openScan();
    let answer = (_: Response | null) => {};
    server.between = ({ photo }) => (photo ? new Promise((resolve) => { answer = resolve; }) : null);
    await scan.choose();
    await comeBack();
    answer(null);
    await settle();
    expect(scan.field().value).toBe(READ);
    const sent = waiting();
    await scan.choose();
    server.signedIn = BEN;
    await comeBack();
    expect([sent.stopped, scan.alert(), scan.field().value]).toEqual([true, CHANGED, ""]);
  });
});
