import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { INPUT } from "@/app/pilot/setup/setup-api";
import { cn } from "./utils";

const names = [...readFileSync("src/app/globals.css", "utf8").matchAll(/^\s*--spacing-([\w-]+):/gm)].map(([, name]) => name);

it("lets the space above that is written last count, by every name there is", () => {
  expect(names).toContain("xs");
  for (const name of names) expect([cn(`mt-${name}`, "mt-0"), cn("mt-4", `mt-${name}`)]).toEqual(["mt-0", `mt-${name}`]);
});

it("gives a field no space above it where the field is told so, and leaves the rest of it as it is", () => {
  expect(INPUT.split(" ")).toContain("mt-xs");
  expect(cn(INPUT, "mt-0 pl-10").split(" ")).toEqual([...INPUT.split(" ").filter((one) => one !== "mt-xs"), "mt-0", "pl-10"]);
});

it("keeps the space above for a wider screen, and both of two spaces at the side", () => {
  expect(cn("mt-xs", "sm:mt-0")).toBe("mt-xs sm:mt-0");
  // The filter in the stock list: room for its arrow, which the style sheet lets win.
  expect(cn("pr-9", "px-md")).toBe("pr-9 px-md");
});
