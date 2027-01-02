// What somebody typed can be a thousand blank lines. Where a screen keeps the line breaks of a text, it shows it with `WrittenText`, which starts
// with 30 lines, or cuts it in its style. The list names the others, each with the reason.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, it } from "vitest";

const PILOT = join(process.cwd(), "src/app/pilot");
/** Each as often as it shows one. */
const WHOLE = [
  // The reader's own words, which nobody else sees here.
  "bottles/history-line.tsx", "bottles/history-line.tsx", "inbox/chat/outgoing-list.tsx", "inbox/chat/outgoing-list.tsx", "market/held-words.tsx", "producers/your-producers.tsx", "safety/my-safety.tsx",
  // What a moderator wrote, for moderators.
  "producers/claims-desk.tsx", "safety/desk/case-view.tsx",
  // A lesson is what its page is for, and its writer is somebody who was let in to write lessons.
  "learn/lesson/lesson-reader.tsx",
  // What the restaurant's own people typed.
  "receiving/missing-wine/ask-owner.tsx", "setup/venue-panel.tsx",
  // No screen: the last line of a draft, and a list that is typed with one thing on each line.
  "inbox/chat/outbox.ts", "setup/setup-api.ts",
];

const KEEPS = "(?:pre|break-spaces)";
/** The classes of a style sheet that keep line breaks and cut nothing, also where the rule is about what is in them. */
const classesIn = (css: string) => [...css.replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .filter(([, , rule]) => new RegExp(`white-space:\\s*${KEEPS}`).test(rule) && !/line-clamp:\s*\d/.test(rule))
  .flatMap(([, selector]) => [...selector.matchAll(/\.([\w-]+)/g)].map(([, name]) => name));
const isCut = (part: string) => part.includes("line-clamp-") && !part.includes("line-clamp-none");

/**
 * How many tags of a source keep line breaks and cut nothing. It counts what stands outside a tag too: a class in a constant, and a text that is
 * split into its lines. It reads the source as text, so it doesn't see a class that is put together from parts.
 */
function wholeIn(source: string, readCss: (path: string) => string): number {
  const classes = [...source.matchAll(/^import (\w+) from "([^"]+\.css)";$/gm)].flatMap(([, name, css]) => classesIn(readCss(css)).map((one) => `\\b${name}(?:\\.${one}\\b|\\["${one}"\\])`));
  const keeps = new RegExp(["^pre\\b", `whitespace-${KEEPS}`, `white-space:\\s*${KEEPS}`, `whiteSpace:\\s*["']${KEEPS}`, "\\.split\\([\"'`/](?:\\\\r\\??)?\\\\n", ...classes].join("|"));
  return source.split("<").filter((part) => keeps.test(part) && !/^WrittenText\b/.test(part) && !isCut(part)).length;
}

const SHEET = 'import styles from "./a.module.css";\n';
it.each([
  ['<p className="whitespace-pre-line">{text}</p>', "", 1],
  ['<p className="[white-space:pre-line]">{text}</p>', "", 1],
  ['<p className="line-clamp-6 sm:line-clamp-none whitespace-pre-line">{text}</p>', "", 1],
  ['<p style={{ whiteSpace: "pre-wrap" }}>{text}</p>', "", 1],
  ["<pre>{text}</pre>", "", 1],
  ['export const SAID = "text-body whitespace-pre-line";', "", 1],
  ['text.split("\\n").map((line) => <p key={line}>{line}</p>)', "", 1],
  ["text.split(/\\r?\\n/)", "", 1],
  [`${SHEET}<p className={styles.words2}>{text}</p>`, ".words2 { white-space: pre-wrap; }", 1],
  [`${SHEET}<div className={styles.note}><p>{text}</p></div>`, ".note p { white-space: pre-line; }", 1],
  [`${SHEET}<p className={styles.b}>{text}</p>`, ".a, .b { white-space: pre-line; }", 1],
  [`${SHEET}<p className={styles.words}>{text}</p>`, "@media (width > 1px) {\n  .words { white-space: pre-line; }\n}", 1],
  [`${SHEET}<p className={styles.words}>{text}</p>`, ".words { white-space: pre-line; -webkit-line-clamp: 3; }", 0],
  ['<p className="line-clamp-3 whitespace-pre-line">{text}</p>', "", 0],
  ['<WrittenText text={text} className="whitespace-pre-line" />', "", 0],
  ['<p className="whitespace-nowrap">{text}</p>', "", 0],
])("finds what keeps its line breaks: %s", (source, css, count) => {
  expect(wholeIn(source, () => css)).toBe(count);
});

it("shows at most 30 lines of what somebody else typed, until the reader asks for all of it", () => {
  const files = readdirSync(PILOT, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !/\.test\.|test-helper/.test(file));
  const found = files.flatMap((file) => {
    const readCss = (path: string) => readFileSync(path.startsWith("@/") ? join(process.cwd(), "src", path.slice(2)) : join(PILOT, dirname(file), path), "utf8");
    return Array.from({ length: wholeIn(readFileSync(join(PILOT, file), "utf8"), readCss) }, () => file);
  });
  expect(found.toSorted()).toEqual(WHOLE.toSorted());
});
