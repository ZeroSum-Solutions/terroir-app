import { act, createElement, useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import { cleanup, click, mount } from "@/test/render";
import type { PhotoPickerProps } from "../media/photo-picker";
import { button, member, said, server, visible } from "../people/people.test-helper";
import { feed, installFeedServer, named, submit, type, uuid } from "./feed.test-helper";
import { PagePosts } from "./page-posts";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("../inbox/wine-choice", () => ({ WineChoice: () => null }));
/** A picker that keeps its own list, as the real one does. Each press on "Add photos" chooses one more, and `arrive` says that all of them are stored. */
const picker = vi.hoisted(() => ({ arrive: () => {}, started: 0 }));
vi.mock("../media/photo-picker", () => ({ PhotoPicker: ({ onChange, disabled }: PhotoPickerProps) => {
  const [ids, setIds] = useState<string[]>([]), [isSending, setSending] = useState(false);
  const report = useEffectEvent(onChange);
  useEffect(() => { picker.started += 1; picker.arrive = () => setSending(false); }, []);
  useEffect(() => report(isSending ? null : { photos: ids.map((mediaId) => ({ mediaId, description: null })), shown: [] }), [ids, isSending]);
  return <div data-picker><button type="button" disabled={disabled} onClick={() => { setSending(true); setIds((all) => [...all, uuid()]); }}>Add photos</button><button type="button" onClick={() => setIds([])}>Remove photos</button><p>{`${ids.length} chosen`}</p></div>;
} }));

installFeedServer();
beforeEach(() => {
  picker.started = 0;
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const PAGE = "00000000-0000-4000-9000-000000000077", WRITE = "Write as Clos Exemple", KEEP = "Close, and keep what you wrote here", GO_ON = "Go on with your post";
const sheet = (part: Element) => part.querySelector("dialog"), chosen = (part: Element) => part.querySelector("dialog [data-picker] p")?.textContent;
const arrive = () => act(async () => picker.arrive());
const posted = () => feed.sent.map(({ command }) => command.kind === "create_post" ? [command.text, command.photos?.photos.length ?? 0] : null);
/** The page around, which may find out that this person can't write for it, or can again. */
const around = { mayWrite: async (_value: boolean) => {} };
/** A press with a finger or a mouse. `click` is one with the keyboard. */
const tap = (target: Element) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
async function open() {
  const writer = named(await member("ana", "Ana"), "Ana");
  server.account = writer.account;
  function Host() {
    const [mayWrite, setMayWrite] = useState(true);
    around.mayWrite = (value) => act(async () => setMayWrite(value));
    return <PagePosts pageId={PAGE} name="Clos Exemple" mayWrite={mayWrite} accountId={writer.account} cleared={0} onChanged={() => {}} />;
  }
  const part = await mount(<Host />);
  await click(button(part, WRITE));
  return part;
}
async function write(part: Element, text: string) {
  await type(part.querySelector("textarea")!, text);
  await click(part.querySelector('input[value="everyone"]')!);
}

describe("photos on a post by a producer's page", () => {
  it("stay when the sheet is closed, also one that is still on its way, and go with the post", async () => {
    const part = await open();
    await write(part, "We start picking.");
    await click(button(part, "Add photos"));
    await click(button(part, KEEP));
    expect([sheet(part), part.querySelector("[data-picker]")]).toEqual([null, null]);
    await arrive();
    await click(button(part, GO_ON));
    expect([chosen(part), picker.started]).toEqual(["1 chosen", 1]);
    await submit(part.querySelector("form")!);
    expect(posted()).toEqual([["We start picking.", 1]]);
    // The next post starts with none.
    await click(button(part, WRITE));
    expect([chosen(part), part.querySelectorAll("[data-picker]").length]).toEqual(["0 chosen", 1]);
  });

  it("stay also when the sheet is closed in the moment in which the first one is chosen", async () => {
    const part = await open();
    await act(async () => { button(part, "Add photos").click(); sheet(part)!.dispatchEvent(new Event("cancel", { cancelable: true })); });
    await arrive();
    await click(button(part, GO_ON));
    expect(chosen(part)).toBe("1 chosen");
  });

  it("are enough for a post, and it waits for them", async () => {
    const part = await open();
    await click(part.querySelector('input[value="everyone"]')!);
    await submit(part.querySelector("form")!);
    expect(said(part)).toEqual(["Write something, or add a wine or a photo."]);
    await click(button(part, "Add photos"));
    expect(said(part)).toEqual([]);
    await submit(part.querySelector("form")!);
    expect([said(part), feed.sent]).toEqual([["Wait for your photos, or take out the ones that can't be sent."], []]);
    await arrive();
    expect(said(part)).toEqual([]);
    // Another one on its way is no reason to say it again before the next press.
    await click(button(part, "Add photos"));
    expect(said(part)).toEqual([]);
    await arrive();
    await submit(part.querySelector("form")!);
    expect(posted()).toEqual([[null, 2]]);
  });

  it("don't take the second half of the double tap that opened the sheet", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000), part = await open();
    await tap(button(part, "Add photos"));
    expect(chosen(part)).toBe("0 chosen");
    now.mockReturnValue(10_500);
    await tap(button(part, "Add photos"));
    expect(chosen(part)).toBe("1 chosen");
    now.mockRestore();
  });

  it("are still there for somebody who can write for the page again", async () => {
    const part = await open();
    await write(part, "We start picking.");
    await click(button(part, "Add photos"));
    await around.mayWrite(false);
    expect([part.querySelector("textarea")!.value, part.querySelector("[data-picker]")]).toEqual(["We start picking.", null]);
    await arrive();
    await around.mayWrite(true);
    await click(button(part, GO_ON));
    expect([chosen(part), picker.started]).toEqual(["1 chosen", 1]);
  });

  it("lead to the first post when its answer was lost and the changed one can't have them", async () => {
    const part = await open();
    await write(part, "We start picking.");
    await click(button(part, "Add photos"));
    await arrive();
    feed.next = ["lost", "MEDIA_NOT_FOUND", "MEDIA_NOT_FOUND", "MEDIA_NOT_FOUND"];
    await submit(part.querySelector("form")!);
    expect(button(part, "Add photos").disabled).toBe(true);
    await click(button(part, "Change it"));
    await type(part.querySelector("textarea")!, "We start picking today.");
    await submit(part.querySelector("form")!);
    const words = visible(sheet(part)!);
    expect(words).toContain("it may be there already. Close this to look for it among the posts below.");
    expect(words).not.toContain(FEED_REFUSALS.MEDIA_NOT_FOUND.message);
    await click(button(part, KEEP));
    expect([...part.querySelectorAll("article")].map((one) => one.textContent)).toEqual([expect.stringContaining("We start picking.")]);
    // It says so again for the same photos, and not for others.
    await click(button(part, GO_ON));
    await submit(part.querySelector("form")!);
    expect(visible(sheet(part)!)).toContain("it may be there already.");
    await click(button(part, "Remove photos"));
    await click(button(part, "Add photos"));
    await arrive();
    await submit(part.querySelector("form")!);
    expect(visible(sheet(part)!)).toContain(FEED_REFUSALS.MEDIA_NOT_FOUND.message);
    expect(visible(sheet(part)!)).not.toContain("it may be there already");
  });

  it("don't lead there when the same was sent again, because a saved one would have been the answer", async () => {
    const part = await open();
    await write(part, "We start picking.");
    await click(button(part, "Add photos"));
    await arrive();
    feed.next = ["offline", "MEDIA_NOT_FOUND"];
    await submit(part.querySelector("form")!);
    await click(button(part, "Try again"));
    expect(posted()).toHaveLength(2);
    expect(visible(sheet(part)!)).toContain(FEED_REFUSALS.MEDIA_NOT_FOUND.message);
    expect(visible(sheet(part)!)).not.toContain("it may be there already");
  });

  it("say what is wrong as ever when nothing was lost before", async () => {
    const part = await open();
    await write(part, "We start picking.");
    await click(button(part, "Add photos"));
    await arrive();
    feed.next = ["MEDIA_NOT_FOUND"];
    await submit(part.querySelector("form")!);
    expect(visible(sheet(part)!)).toContain(FEED_REFUSALS.MEDIA_NOT_FOUND.message);
    expect(visible(sheet(part)!)).not.toContain("it may be there already");
  });
});
