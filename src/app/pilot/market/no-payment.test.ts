// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const PLACES = ["src/app/pilot/market", "src/app/api/pilot/market", "src/domains/pilot/market"];
const files = PLACES.flatMap((place) => readdirSync(join(process.cwd(), place), { recursive: true, encoding: "utf8" }).map((name) => join(place, name)))
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$|test-helpers/.test(name));
/** What a file does and says, without what its comments explain. */
const said = (file: string) => readFileSync(join(process.cwd(), file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
/** Words of a shop that takes money or sends goods. */
const OF_A_SHOP = /pay|paid|checkout|check out|basket|\bcart|\bbuy now|purchase|\border(s|ed)?\b|ship(ping|ped|ment|s)?\b|deliver|courier|escrow|refund|invoice|commission|\bfees?\b|\btax|stripe/gi;

describe("Market takes no payment and sends nothing", () => {
  it("has two pages and one route, and none of them is a till", () => {
    expect(files.filter((name) => /\/(page|route)\.tsx?$/.test(name)).sort()).toEqual([
      "src/app/api/pilot/market/route.ts", "src/app/pilot/market/listing/page.tsx", "src/app/pilot/market/page.tsx",
    ]);
  });

  it("has no word, field or command of a shop, but for the one that says that Terroir has no part in it", () => {
    const found = files.flatMap((file) => said(file).split("\n").flatMap((line) => (line.match(OF_A_SHOP) ? [`${file.split("/").at(-1)}: ${line.trim()}`] : [])));
    expect(found).toEqual([expect.stringContaining("Settle payment and handover between the two of you, in your chat. Terroir takes no part in either.")]);
  });
});
