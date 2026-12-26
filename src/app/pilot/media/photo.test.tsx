import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Photo, type PhotoProps } from "./photo";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const photo = { mediaId: id(1), description: "The top shelf", width: 800, height: 600 };
let box: HTMLElement;
let root: Root;
/** The address from the root of our own site: the image component writes it out in full. */
const address = () => { const { origin, pathname, search } = new URL(box.querySelector("img")!.src); return origin === location.origin ? pathname + search : origin; };
/** The empty part that keeps the space: it has the photo's proportions, and the box is as high as it is unless long words need more. */
const space = () => (box.firstElementChild!.firstElementChild as HTMLElement).style.aspectRatio;
const show = (more: Partial<PhotoProps["photo"]> = {}) => act(async () => root.render(<Photo photo={{ ...photo, ...more }} />));

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  box = document.createElement("div"); document.body.append(box); root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); });

it("shows the stored photo from our own server, with its words and its own size", async () => {
  await show();
  const picture = box.querySelector("img")!;
  expect(address()).toBe(`/api/pilot/media?id=${id(1)}`);
  expect(picture.hasAttribute("srcset")).toBe(false);
  expect([picture.alt, picture.getAttribute("width"), picture.getAttribute("height")]).toEqual(["The top shelf", "800", "600"]);
  expect(space()).toBe("800 / 600");
  await show({ description: null });
  expect(box.querySelector("img")!.alt).toBe("Photo without a description");
});

it("keeps the space and says so when the photo can't be loaded, and tries again for another photo", async () => {
  await show();
  await act(async () => { box.querySelector("img")!.dispatchEvent(new Event("error")); });
  expect(box.querySelector("img")).toBeNull();
  expect(box.textContent).toBe("This photo can’t be shown right now. The top shelf");
  expect(space()).toBe("800 / 600");
  await show({ mediaId: id(2) });
  expect(address()).toBe(`/api/pilot/media?id=${id(2)}`);
});
