// @vitest-environment happy-dom

import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { LastPress, useMayGoOn } from "./last-press";

let root: Root, box: HTMLElement, mayGoOn: ReturnType<typeof useMayGoOn>;
const at = (name: string) => box.querySelector<HTMLElement>(`[data-is="${name}"]`)!;
const press = (name: string) => act(async () => at(name).click());

/** Two sections with a line for the answer in each, and a button outside of them. */
function Page() {
  const [isGone, setIsGone] = useState(false), may = useMayGoOn();
  useEffect(() => { mayGoOn = may; }, [may]);
  return (
    <div onClickCapture={(event) => { if ((event.target as HTMLElement).dataset.is === "stopped") event.stopPropagation(); }}>
      <button data-is="outside" />
      <section><button data-is="first" /><button data-is="stopped" /><p data-is="line" tabIndex={-1} /></section>
      {isGone ? null : <section><button data-is="second" /><a data-is="link" href="#there">There</a><input data-is="field" /><p data-is="words" /><button data-is="last" onClick={() => setIsGone(true)} /></section>}
    </div>
  );
}

beforeEach(async () => {
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(<LastPress><Page /></LastPress>));
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); });

it.each([
  ["nothing", [], true],
  ["the same section", ["second", "first"], true],
  ["another section", ["first", "second"], false],
  ["a link there", ["first", "link"], false],
  ["a field there", ["first", "field"], false],
  ["plain text there, which nobody chooses", ["first", "words"], true],
  ["something outside of the sections", ["second", "outside"], true],
  ["a section that has gone since", ["first", "last"], true],
  ["something else, and then a press that was stopped", ["second", "stopped"], false],
])("lets an answer move the focus or not after a press on %s", async (_what, presses, may) => {
  for (const one of presses) await press(one);
  expect(mayGoOn(at("line"))).toBe(may);
});

it("never takes the focus from somebody who is somewhere else, but from the place of the press itself", () => {
  at("first").focus();
  expect([mayGoOn(at("line")), mayGoOn(at("line"), at("first"))]).toEqual([false, true]);
});
