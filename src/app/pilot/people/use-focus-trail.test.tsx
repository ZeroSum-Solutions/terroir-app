import { act, useLayoutEffect, useRef, useState } from "react";
import { afterEach, expect, it } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { useFocusTrail } from "./use-focus-trail";

/** One line in a part of the page. The browser may draw before the effects run, and a line that is empty by then has lost the focus. */
function Part() {
  const trail = useFocusTrail(), line = useRef<HTMLParagraphElement>(null), [text, setText] = useState<string | null>("Something was said.");
  useLayoutEffect(() => { if (text === null) line.current?.blur(); }, [text]);
  return (
    <section tabIndex={-1} {...trail}>
      <p ref={line} tabIndex={-1}>{text}</p>
      <button type="button" onClick={() => setText((now) => now === null ? "Something else." : null)}>Change</button>
    </section>
  );
}
const at = (page: Element, name: string) => act(async () => page.querySelector<HTMLElement>(name)!.focus());
afterEach(cleanup);

it("keeps the focus in the part when a line is emptied and the browser draws first", async () => {
  const page = await mount(<Part />);
  await at(page, "p");
  await click(page.querySelector("button")!);
  expect(document.activeElement).toBe(page.querySelector("section"));
});

it("leaves someone alone who went on before the line was emptied, and who left the part", async () => {
  const page = await mount(<Part />);
  await at(page, "p");
  await at(page, "button");
  await click(page.querySelector("button")!);
  expect(document.activeElement).toBe(page.querySelector("button"));
  await act(async () => page.querySelector("button")!.blur());
  await click(page.querySelector("button")!);
  expect(document.activeElement).toBe(document.body);
});
