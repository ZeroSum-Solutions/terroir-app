// What somebody typed can be a thousand blank lines. Where a screen keeps the line breaks of a text, it shows it with `WrittenText`, which starts
// with 30 lines, or cuts it in its style. The list names the others, each with the reason.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, it } from "vitest";

const PILOT = join(process.cwd(), "src/app/pilot");
/** The consumer side. The restaurant's own screens show what its own people typed. */
const LANES = ["bottles", "clubs", "feed", "inbox", "label", "learn", "market", "media", "people", "producers", "reviews", "safety", "storage", "story", "wines"];

const WHOLE = [
  // The reader's own words, which nobody else sees here.
  "bottles/history-line.tsx <li", "bottles/history-line.tsx <p", "inbox/chat/outgoing-list.tsx <p", "inbox/chat/outgoing-list.tsx <p", "market/held-words.tsx <p", "producers/your-producers.tsx <p", "safety/my-safety.tsx <p",
  // What a moderator wrote, for moderators.
  "producers/claims-desk.tsx <p", "safety/desk/case-view.tsx <p",
  // A lesson is what its page is for, and its writer is somebody who was let in to write lessons.
  "learn/lesson/lesson-reader.tsx <p",
];

/** The classes of a style sheet that keep line breaks and cut nothing. */
const keepsLines = (css: string) => [...css.matchAll(/^\.([a-zA-Z]+) \{([^}]*)\}/gm)].filter(([, , rule]) => /white-space: (pre|break-spaces)/.test(rule) && !rule.includes("line-clamp")).map(([, name]) => name);

it("shows at most 30 lines of what somebody else typed, until the reader asks for all of it", () => {
  const found = LANES.flatMap((lane) => {
    const files = readdirSync(join(PILOT, lane), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx") && !file.includes(".test"));
    return files.flatMap((file) => {
      const source = readFileSync(join(PILOT, lane, file), "utf8");
      const classes = [...source.matchAll(/^import (\w+) from "(\..*\.module\.css)";$/gm)].flatMap(([, name, css]) => keepsLines(readFileSync(join(PILOT, lane, dirname(file), css), "utf8")).map((one) => `${name}\\.${one}\\b`));
      const keeps = new RegExp(["whitespace-(?:pre|break-spaces)", ...classes].join("|"));
      return source.split("<").filter((tag) => /^[a-zA-Z]/.test(tag) && keeps.test(tag) && !/^WrittenText\b|line-clamp-/.test(tag)).map((tag) => `${lane}/${file} <${/^\w+/.exec(tag)![0]}`);
    });
  });
  expect(found.toSorted()).toEqual(WHOLE.toSorted());
});
