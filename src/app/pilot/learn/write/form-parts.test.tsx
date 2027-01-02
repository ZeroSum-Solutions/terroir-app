import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { button, fields, press, type, uuid } from "../learn.test-helper";
import { Newer, Part, Parts, Wines } from "./form-parts";
import type { Base, Wine } from "./lesson-draft";
import { Field } from "./write-parts";

afterEach(cleanup);

const slope: Wine = { wineId: uuid(60), editionId: uuid(70), words: "Example Estate, Slope, 2019", off: false, added: false };
const shownSlope: Base["wines"][number] = { wineId: uuid(60), editionId: uuid(70), producer: "Example Estate", name: "Slope", style: "red", vintage: 2019 };

/** A group of up to three parts, each with one field. */
function Group({ busy = false }: { busy?: boolean }) {
  const [parts, setParts] = useState([{ key: 1, words: "" }]);
  return (
    <Parts title="The lesson" count={parts.length} more="Add a part" full={parts.length === 3} busy={busy} onMore={() => setParts([...parts, { key: parts.at(-1)!.key + 1, words: "" }])}>
      {parts.map(({ key, words }, index) => (
        <Part key={key} kind="part" number={index + 1} filled={words !== ""} busy={busy} onRemove={parts.length > 1 ? () => setParts(parts.filter((one) => one.key !== key)) : null}>
          <Field name={`text-${key}`} label="Text" value={words} disabled={busy} onType={(typed) => setParts(parts.map((one) => (one.key === key ? { key, words: typed } : one)))} />
        </Part>
      ))}
    </Parts>
  );
}
const words = (page: Element) => fields(page, "Text").map(({ value }) => value);

describe("a group of parts", () => {
  it("goes on in a part that was added, up to as many as there can be, and never loses the last one", async () => {
    const page = await mount(<Group />);
    expect(button(page, "Take out part 1")).toBeUndefined();
    await press(page, "Add a part");
    expect(document.activeElement).toBe(fields(page, "Text")[1]);
    await press(page, "Add a part");
    expect(button(page, "Add a part")).toBeUndefined();
    expect(page.textContent).toContain("That is as many as a lesson can have.");
    expect([...page.querySelectorAll("legend")].map(({ textContent }) => textContent)).toEqual(["Part 1", "Part 2", "Part 3"]);
  });

  it("asks before it takes out a part with words in it, and goes on at its title", async () => {
    const page = await mount(<Group />);
    await type(page, "Text", "First");
    await press(page, "Add a part");
    await press(page, "Take out part 2");
    expect(document.activeElement?.textContent).toBe("The lesson");
    await press(page, "Add a part");
    await type(page, "Text", "Second", 1);
    await press(page, "Take out part 1");
    expect(document.activeElement?.textContent).toBe("Keep it");
    await press(page, "Keep it");
    expect(document.activeElement?.textContent).toBe("Take out part 1");
    expect(words(page)).toEqual(["First", "Second"]);
    await press(page, "Take out part 1");
    await press(page, "Take it out");
    expect(words(page)).toEqual(["Second"]);
    expect(document.activeElement?.textContent).toBe("The lesson");
  });

  it("can't be changed while it is being sent", async () => {
    const page = await mount(<Group busy />);
    expect([button(page, "Add a part"), ...fields(page, "Text")].map(({ disabled }) => disabled)).toEqual([true, true]);
    for (const filled of [false, true]) expect(button(await mount(<Part kind="part" number={2} filled={filled} busy onRemove={() => undefined}>Words</Part>), "Take out part 2").disabled).toBe(true);
    expect(button(await mount(<Wines wines={[slope]} shown={null} full={false} busy onSwitch={() => undefined} />), "Take off").disabled).toBe(true);
  });
});

it("tells a field's help and what is wrong with it to a screen reader", async () => {
  const page = await mount(<Field name="text" label="Text" hint="Plain text." problem="Write the text." value="" rows={3} disabled={false} onType={() => undefined} />);
  const [field] = fields(page, "Text");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(field.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent)).toEqual(["Plain text.", "Write the text."]);
  const [fine] = fields(await mount(<Field name="title" label="Title" value="" disabled={false} onType={() => undefined} />), "Title");
  expect([fine.getAttribute("aria-invalid"), fine.getAttribute("aria-describedby")]).toEqual([null, null]);
});

describe("a version that came out while someone typed", () => {
  const lesson = { lessonId: uuid(1), version: 4, changes: [{ version: 4, note: "Their summary.", at: "" }, { version: 3, note: "A source.", at: "" }, { version: 2, note: "Old note.", at: "" }] } as unknown as Base;

  it.each([
    [2, false, "Version 4 came out while you were writing.", ["Their summary.", "A source."]], [2, true, "Version 4 came out while you were writing. One of these changes may be the one you sent.", ["Their summary.", "A source."]],
    [3, true, "Version 4 came out while you were writing. It may be the one you sent.", ["Their summary."]],
  ])("is named with what is new since version %i, own: %s", async (base, own, first, notes) => {
    const page = await mount(<Newer lesson={lesson} base={base} own={own} onGoOn={() => undefined} />), alert = page.querySelector("[role=alert]")!;
    expect(alert.querySelector("p")?.textContent).toBe(first);
    expect([...alert.querySelectorAll("li")].map(({ textContent }) => textContent)).toEqual(notes);
    expect(document.activeElement).toBe(alert);
  });
});

describe("the wines of a lesson", () => {
  const rows = (page: Element) => [...page.querySelectorAll("li")].map(({ textContent }) => textContent.replace(" (opens in a new tab)", ""));

  it("can be taken off and put back, and one that the lesson doesn't show under its name any more is marked", async () => {
    const onSwitch = vi.fn(), other: Wine = { ...slope, editionId: null, words: "Example Estate, Slope", off: true };
    const page = await mount(<Wines wines={[slope, other]} shown={[{ ...shownSlope, wineId: uuid(61), name: "The Slope" }]} full={false} busy={false} onSwitch={onSwitch} />);
    expect(rows(page)).toEqual(["Example Estate, Slope, 2019The lesson doesn’t show it under this name any more.Take off", "Example Estate, SlopeTaken offPut back"]);
    expect(page.querySelector('[aria-label="Put back Example Estate, Slope"]')).not.toBeNull();
    await press(page, "Take off");
    await press(page, "Put back");
    expect(onSwitch.mock.calls).toEqual([[slope], [other]]);
  });

  it("marks none whose page was merged into another of that name, or got another name, and none while it isn't known", async () => {
    for (const shown of [[{ ...shownSlope, wineId: uuid(61), editionId: uuid(71) }], [{ ...shownSlope, name: "Slope Reserve" }], null]) {
      expect(rows(await mount(<Wines wines={[slope]} shown={shown} full={false} busy={false} onSwitch={() => undefined} />))).toEqual(["Example Estate, Slope, 2019Take off"]);
    }
  });

  it("marks none that was added in this form, and opens each one in a new tab", async () => {
    const page = await mount(<Wines wines={[{ ...slope, added: true }, { ...slope, editionId: null }]} shown={[]} full={false} busy={false} onSwitch={() => undefined} />);
    expect(rows(page).map((row) => row.includes("doesn’t show it"))).toEqual([false, true]);
    expect([...page.querySelectorAll("a")].map((link) => [link.getAttribute("href"), link.target])).toEqual([[`/pilot/wines?id=${uuid(60)}&edition=${uuid(70)}`, "_blank"], [`/pilot/wines?id=${uuid(60)}`, "_blank"]]);
  });

  it("can't be put back while the lesson has as many as it can hold", async () => {
    const page = await mount(<Wines wines={[slope, { ...slope, editionId: null, off: true }]} shown={null} full busy={false} onSwitch={() => undefined} />);
    expect(["Take off", "Put back"].map((name) => button(page, name).disabled)).toEqual([false, true]);
  });
});
