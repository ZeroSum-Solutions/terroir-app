import { describe, expect, it } from "vitest";
import { salesServingSchema } from "./contract";
import type { SalesFileProfile } from "./profile";
import { readSalesFile, readSalesHeadings, type SalesFileReading } from "./read-file";
import {
  BERLIN, bytes, lines, NEW_YORK, plainProfile, PRIVATE_WORDS, QUOTED_FILE, QUOTED_HEADINGS, quotedProfile, SEMICOLON_HEADINGS, semicolonProfile,
} from "./sales-file.fixtures.test-helper";

async function reading(file: Uint8Array, profile: SalesFileProfile, zone: string): Promise<SalesFileReading> {
  const result = await readSalesFile(file, profile, zone);
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result;
}
async function refusal(file: Uint8Array, profile: SalesFileProfile, zone = BERLIN): Promise<string> {
  const result = await readSalesFile(file, profile, zone);
  return result.ok ? "accepted" : result.problems.join(" ");
}
const german = (...rows: string[]) => reading(lines(SEMICOLON_HEADINGS, ...rows), semicolonProfile, BERLIN);

describe("a quoted, accented file with CRLF and a byte order mark", () => {
  it("reads every row, one entry per serving", async () => {
    const { servings, problems, summary } = await reading(QUOTED_FILE, quotedProfile, NEW_YORK);
    expect(problems).toEqual([]);
    expect(summary).toEqual({ rows: 3, readRows: 3, problemRows: 0, blankRows: 0, servings: 4 });
    expect(servings[0]).toEqual({
      sourceEventId: "1001/1#1", sourceLineId: "1001/1", servingNumber: 1, servingCount: 2, idOrigin: "source", revision: "1",
      itemKey: "W-1", itemKeyOrigin: "source", itemLabel: 'Château Exemple, "Réserve", verre', quantity: 1, unit: "glass",
      status: "sale", occurredAt: "2026-12-06T00:30:00Z", unitPrice: { amountMinor: 1400, currency: "USD" },
    });
    expect(servings.map((serving) => [serving.sourceEventId, serving.status, serving.occurredAt, serving.unitPrice?.amountMinor])).toEqual([
      ["1001/1#1", "sale", "2026-12-06T00:30:00Z", 1400],
      ["1001/1#2", "sale", "2026-12-06T00:30:00Z", 1400],
      ["1001/2#1", "void", "2026-12-06T00:31:00Z", undefined],
      ["1002/1#1", "refund", "2026-12-05T05:05:00Z", 101450],
    ]);
    for (const serving of servings) expect(salesServingSchema.safeParse(serving).success).toBe(true);
  });

  it("offers the headings without any row below them", () => {
    const result = readSalesHeadings(QUOTED_FILE);
    expect(result).toEqual({ ok: true, separator: ",", headings: QUOTED_HEADINGS.split(",") });
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
});

describe("a semicolon file with decimal commas and no line id", () => {
  it("reads it and marks the ids as derived", async () => {
    const { servings } = await german("Weißwein, trocken;1,00;22.06.2026 19:30;1.014,50;x", "Rosé;-1;22.06.2026 19:31;-9,5 €;x");
    expect(servings).toHaveLength(2);
    expect(servings[0]).toMatchObject({
      idOrigin: "derived", itemKey: "Weißwein, trocken", itemKeyOrigin: "label", occurredAt: "2026-06-22T17:30:00Z",
      unitPrice: { amountMinor: 101450, currency: "EUR" }, status: "sale",
    });
    expect(servings[1]).toMatchObject({ status: "refund", quantity: 1, unitPrice: { amountMinor: 950, currency: "EUR" } });
    expect(readSalesHeadings(lines(SEMICOLON_HEADINGS))).toMatchObject({ separator: ";" });
  });

  it("gives the same ids when the file is read again, and separate ids to identical lines", async () => {
    const rows = ["Rosé;1;22.06.2026 19:30;9,50;x", "Rosé;1;22.06.2026 19:30;9,50;y", "Weiß;2;22.06.2026 19:30;9,50;x"];
    const first = await german(...rows);
    expect((await german(...rows)).servings).toEqual(first.servings);
    const ids = first.servings.map((serving) => serving.sourceEventId);
    expect(new Set(ids).size).toBe(4);
    expect(ids[0]).toMatch(/^derived-v1-[0-9a-f]{64}-1#1$/);
    expect(ids[1]).toBe(ids[0].replace("-1#1", "-2#1"));
    // Other rows, accents typed another way and unmapped columns do not change an id.
    const moved = await german("Neu;1;22.06.2026 18:00;5,00;z", "Rose\u0301;1,0;22.06.2026 19:30:00;9,5;someone else");
    expect(moved.servings[1].sourceEventId).toBe(ids[0]);
  });
});

describe("a file that starts by naming its separator", () => {
  it.each(["sep=;\r\n", "\uFEFFSEP=;\n", '"sep=;"\r', "sep=;;;;\r\n"])("skips that line and keeps the line numbers: %j", async (first) => {
    const file = bytes(`${first}${SEMICOLON_HEADINGS}\r\nRosé;1;22.06.2026 19:30;9,50;x\r\nRosé;none;22.06.2026 19:30;9,50;x\r\n`);
    expect(readSalesHeadings(file)).toEqual({ ok: true, separator: ";", headings: SEMICOLON_HEADINGS.split(";") });
    const { problems, summary } = await reading(file, semicolonProfile, BERLIN);
    expect(problems.map((problem) => problem.row)).toEqual([4]);
    expect(summary).toEqual({ rows: 2, readRows: 1, problemRows: 1, blankRows: 0, servings: 1 });
  });

  it("settles a tie, and the person's own choice still wins", () => {
    expect(readSalesHeadings(lines("sep=;", "a,b;c"))).toMatchObject({ ok: true, separator: ";", headings: ["a,b", "c"] });
    expect(readSalesHeadings(lines("sep=;", "a,b;c"), ",")).toMatchObject({ ok: true, separator: ",", headings: ["a", "b;c"] });
  });

  it("is only that whole first line, and never stands in for headings", () => {
    expect(readSalesHeadings(lines("sep=;"))).toMatchObject({ ok: false, problems: [expect.stringContaining("column headings")] });
    expect(readSalesHeadings(lines("sep=a;", "PRIVATE-GUEST;1"))).toMatchObject({ ok: true, headings: ["sep=a", ""] });
    expect(readSalesHeadings(lines("sep=a;b"))).toMatchObject({ ok: true, headings: ["sep=a", "b"] });
    expect(readSalesHeadings(lines("a;b", "sep=;"))).toMatchObject({ ok: true, headings: ["a", "b"] });
  });
});

describe("a file that names a separator Terroir does not read", () => {
  it.each(["\t", "|", ":"])("is refused and not guessed, unless the person says: %j", (mark) => {
    const file = lines(`sep=${mark}`, `Item, Name${mark}Qty${mark}Time`, `W${mark}1${mark}2`);
    expect(readSalesHeadings(file)).toEqual({ ok: false, problems: [expect.stringContaining("Use a file with commas or semicolons")] });
    expect(readSalesHeadings(lines(`sep=${mark}`, "a,b"), ",")).toMatchObject({ ok: true, headings: ["a", "b"] });
  });
});

describe("clock changes", () => {
  it.each([
    [BERLIN, "29.03.2026 02:30", "did not exist"],
    [BERLIN, "25.10.2026 02:30", "happened twice"],
    [NEW_YORK, "08.03.2026 02:00", "did not exist"],
    [NEW_YORK, "01.11.2026 01:59:59", "happened twice"],
    [BERLIN, "31.04.2026 19:30", "not a date and time that exists"],
  ])("reports %s %s and does not guess", async (zone, when, words) => {
    const { servings, problems } = await reading(lines(SEMICOLON_HEADINGS, `Rosé;1;${when};9,50;x`), semicolonProfile, zone);
    expect(servings).toEqual([]);
    expect(problems).toEqual([{ row: 2, lastRow: 2, issues: [{ field: "occurredAt", message: expect.stringContaining(words), value: when }] }]);
  });

  it.each([
    [BERLIN, "29.03.2026 01:59:59", "2026-03-29T00:59:59Z"],
    [BERLIN, "29.03.2026 03:00", "2026-03-29T01:00:00Z"],
    [BERLIN, "25.10.2026 01:59:59", "2026-10-24T23:59:59Z"],
    [BERLIN, "25.10.2026 03:00", "2026-10-25T02:00:00Z"],
    [NEW_YORK, "08.03.2026 03:00", "2026-03-08T07:00:00Z"],
    [NEW_YORK, "01.11.2026 02:00", "2026-11-01T07:00:00Z"],
  ])("reads the times either side: %s %s", async (zone, when, instant) => {
    const { servings } = await reading(lines(SEMICOLON_HEADINGS, `Rosé;1;${when};9,50;x`), semicolonProfile, zone);
    expect(servings[0].occurredAt).toBe(instant);
  });

  it.each(["", "Not/AZone", "+02:00"])("needs a named time zone: %j", async (zone) => {
    expect(await refusal(lines(SEMICOLON_HEADINGS, "Rosé;1;22.06.2026 19:30;9,50;x"), semicolonProfile, zone)).toContain("time zone");
  });
});

describe("columns nobody mapped", () => {
  it("never appear in the result, even for rows that can't be read", async () => {
    const [server, guest, card] = PRIVATE_WORDS;
    const file = lines(
      QUOTED_HEADINGS,
      `1,1,${server},W,Wine,1,Sold,12/05/2026,7:30 PM,14,${guest},${card}`,
      `1,2,${server},W,Wine,none,Sold,12/05/2026,7:30 PM,14,${guest},${card}`,
      `1,3,${server},W,Wine, unquoted,1,Sold,12/05/2026,7:30 PM,14,${guest},${card}`,
      `1,4,${server}`,
      `1,5,"${server}" x,W,Wine,1,Sold,12/05/2026,7:30 PM,14,${guest},${card}`,
      `1,6,"${server},W,Wine,1,Sold,12/05/2026,7:30 PM,14,${guest},${card}`,
    );
    const result = await reading(file, quotedProfile, NEW_YORK);
    expect(result.summary).toMatchObject({ rows: 6, readRows: 1, problemRows: 5 });
    for (const word of PRIVATE_WORDS) expect(JSON.stringify(result)).not.toContain(word);
  });

  it.each([
    ["a name with a comma, then a blank note", "id,at,qty,guest,item,note", "1,2026-05-01T19:30:00Z,1,PRIVATE, PRIVATE-GUEST,Merlot,"],
    ["a name that shifts into the quantity", "id,guest,qty,item,at,note", "1,PRIVATE, PRIVATE-GUEST,2,Merlot,2026-05-01T19:30:00Z,"],
    ["a decimal comma that shifts the price", "id,at,qty,item,price,note", "1,2026-05-01T19:30:00Z,1,Merlot,14,50,"],
  ])("never move into a mapped one: %s", async (_name, headings, row) => {
    const profile = { ...plainProfile, unitPrice: headings.includes("price") ? { column: "price", currency: "USD" } : null };
    // Every row has the same blank cell over, so the file as a whole looks consistent.
    const result = await reading(lines(headings, row, row), profile, NEW_YORK);
    expect(result.servings).toEqual([]);
    expect(result.problems.map((problem) => problem.row)).toEqual([2, 3]);
    expect(result.problems[0].issues).toEqual([{ field: null, message: expect.stringContaining("7 columns and the headings have 6") }]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
});

describe("a quoted value that runs over more than one line", () => {
  it.each([
    ["an unmapped column", "id,at,qty,item,server", ['1,2026-05-01T19:30:00Z,1,Merlot,"PRIVATE', '2,2026-05-01T19:31:00Z,1,Syrah,5"']],
    ["two sales joined into one of the right width", "id,server,item,qty,at", ['1,"PRIVATE,Wine A,1,2026-05-01T19:30:00Z', '2,PRIVATE",Wine B,2,2026-05-01T19:31:00Z']],
  ])("is reported with every line it covers: %s", async (_name, headings, rows) => {
    const good = headings.split(",").map((name) => ({ id: "3", at: "2026-05-01T19:32:00Z", qty: "1", item: "Rosé", server: "x" })[name]).join(",");
    const result = await reading(lines(headings, ...rows, good), plainProfile, NEW_YORK);
    expect(result.servings.map((serving) => serving.sourceLineId)).toEqual(["3"]);
    expect(result.problems).toEqual([{ row: 2, lastRow: 3, issues: [{ field: null, message: expect.stringMatching(/more than one line.*counted by the lines of the file/) }] }]);
    expect(result.summary).toEqual({ rows: 3, readRows: 1, problemRows: 2, blankRows: 0, servings: 1 });
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });

  it.each(["\n", "\r\n", "\r"])("counts lines of the file the same way for every kind of record, with line end %j", async (end) => {
    const at = "2026-05-01T19:30:00Z";
    const file = bytes(["id,at,qty,item,server", `"1"x,${at},1,Merlot,"A`, 'B"', `2,${at},1,Merlot,"A`, 'B"', `3,${at},none,Merlot,x`].join(end) + end);
    const { problems, summary } = await reading(file, plainProfile, NEW_YORK);
    expect(problems.map(({ row, lastRow }) => [row, lastRow])).toEqual([[2, 3], [4, 5], [6, 6]]);
    expect(summary).toMatchObject({ rows: 5, readRows: 0, problemRows: 5 });
  });

  it("never brings a row below into the headings", async () => {
    const file = lines('Artikel;Menge;"Kellner', '1;2;PRIVATE"');
    for (const result of [readSalesHeadings(file), readSalesHeadings(file, ";"), await readSalesFile(file, semicolonProfile, BERLIN)]) {
      expect(result).toEqual({ ok: false, problems: [expect.stringMatching(/headings can't be read.*more than one line/)] });
      expect(JSON.stringify(result)).not.toContain("PRIVATE");
    }
  });
});

describe("rows that can't be read", () => {
  it("are all reported with their line number in the file", async () => {
    const { servings, problems, summary } = await german(
      "Rosé;1;22.06.2026 19:30;9,50;x", "", "Rosé;1,5;22.06.2026 19:30;9,50;x", ";0;22/06.2026 19:30;9.50;x",
      "Rosé;1;22.06.2026 7:30 PM;9,505;x", "Rosé;501;22.06.2026 19:30;;x", ";;;;", "Total;2;;19,00;",
    );
    expect(servings).toHaveLength(1);
    expect(problems.map(({ row, issues }) => [row, issues.map((issue) => issue.field)])).toEqual([
      [4, ["quantity"]], [5, ["itemLabel", "quantity", "unitPrice", "occurredAt"]], [6, ["unitPrice", "occurredAt"]], [7, ["quantity"]], [9, ["occurredAt"]],
    ]);
    expect(summary).toEqual({ rows: 6, readRows: 1, problemRows: 5, blankRows: 2, servings: 1 });
  });

  it("count every row a broken quote ran over", async () => {
    const { problems, summary } = await german("Rosé;1;22.06.2026 19:30;9,50;x", '"Weiß;1;22.06.2026 19:30;9,50;x', "Rot;1;22.06.2026 19:30;9,50;x", "Rot;1;22.06.2026 19:31;9,50;x");
    expect(problems).toEqual([{ row: 3, lastRow: 5, issues: [{ field: null, message: expect.stringContaining("never closed") }] }]);
    expect(summary).toMatchObject({ rows: 4, readRows: 1, problemRows: 3 });
    const closedLater = await german('"Weiß;1;22.06.2026 19:30;9,50;x', '"Rot";1;22.06.2026 19:30;9,50;x', "Rosé;1;22.06.2026 19:30;9,50;x");
    expect(closedLater.problems).toMatchObject([{ row: 2, lastRow: 3 }]);
    expect(closedLater.summary).toMatchObject({ rows: 3, readRows: 1, problemRows: 2 });
  });

  it("report a time with its own offset in a year no till has", async () => {
    const profile: SalesFileProfile = { ...semicolonProfile, occurredAt: { kind: "with_offset", column: "Zeit" } };
    const { servings, problems } = await reading(lines(SEMICOLON_HEADINGS, "Rosé;1;0026-05-01T19:30:00Z;9,50;x", "Rosé;1;2026-05-01T19:30:00+02:00;9,50;x"), profile, BERLIN);
    expect(problems).toMatchObject([{ row: 2, issues: [{ field: "occurredAt" }] }]);
    expect(servings.map((serving) => serving.occurredAt)).toEqual(["2026-05-01T17:30:00Z"]);
  });

  it("report a word with no meaning set and a minus with none", async () => {
    const { problems } = await reading(lines(QUOTED_HEADINGS, "1,1,s,W,Wine,-1,Comped,12/05/2026,7:30 PM,14,g,c"), quotedProfile, NEW_YORK);
    expect(problems[0].issues).toEqual([
      { field: "status", message: expect.stringContaining("Say what it means"), value: "Comped" },
      { field: "quantity", message: expect.stringContaining("below zero"), value: "-1" },
    ]);
  });

  it("accept a minus on a line already marked void or refund, but not on a sale", async () => {
    const row = (line: number, status: string) => `1,${line},s,W,Wine,-1,${status},12/05/2026,7:30 PM,14,g,c`;
    const { servings, problems } = await reading(lines(QUOTED_HEADINGS, row(1, "Voided"), row(2, "Returned"), row(3, "Sold")), quotedProfile, NEW_YORK);
    expect(servings.map(({ status, quantity }) => [status, quantity])).toEqual([["void", 1], ["refund", 1]]);
    expect(problems).toMatchObject([{ row: 4, issues: [{ field: "quantity" }] }]);
  });
});

describe("line ids and revisions from the file", () => {
  const withRevisions: SalesFileProfile = { ...quotedProfile, revision: "Server", revisionSequence: "Guest" };
  const row = (id: string, quantity: number, revision: string, sequence: string) => `${id},W,Wine,${quantity},Sold,12/05/2026,7:30 PM,14,${sequence},c`.replace(/^(\d+,\d+)/, `$1,${revision}`);

  it("keeps each revision of a line under the same line id", async () => {
    const { servings } = await reading(lines(QUOTED_HEADINGS, row("7,1", 2, "a", "1"), row("7,1", 1, "b", "2")), withRevisions, NEW_YORK);
    expect(servings.map(({ sourceLineId, sourceEventId, revision, revisionSequence }) => [sourceLineId, sourceEventId, revision, revisionSequence])).toEqual([
      ["7/1", "7/1#1", "a", 1], ["7/1", "7/1#2", "a", 1], ["7/1", "7/1#1", "b", 2],
    ]);
  });

  it("counts a plain repeat once and takes neither side of a contradiction", async () => {
    const { servings, problems, summary } = await reading(
      lines(QUOTED_HEADINGS, row("7,1", 1, "a", "1"), row("7,1", 1, "a", "1"), row("8,1", 1, "a", "1"), row("8,1", 2, "a", "1")), withRevisions, NEW_YORK);
    expect(servings.map((serving) => serving.sourceLineId)).toEqual(["7/1"]);
    expect(problems.map(({ row: number }) => number)).toEqual([3, 4, 5]);
    expect(problems[0].issues[0].message).toContain("counted once");
    expect(summary).toMatchObject({ rows: 4, readRows: 1, problemRows: 3 });
  });
});

describe("check numbers and line ids as the till wrote them", () => {
  it("stay apart when they differ only in the spaces inside", async () => {
    const at = "2026-05-01T19:30:00Z";
    const { servings, problems } = await reading(lines("id,at,qty,item", `A B,${at},1,Wine`, ` A  B ,${at},1,Wine`), plainProfile, NEW_YORK);
    expect(problems).toEqual([]);
    expect(servings.map((serving) => serving.sourceLineId)).toEqual(["A B", "A  B"]);
  });

  it("can be any check number the file allows when the line id is worked out", async () => {
    const profile: SalesFileProfile = { ...semicolonProfile, identity: { kind: "derived", check: "Kellner" } };
    const { servings, problems } = await reading(lines(SEMICOLON_HEADINGS, `Rosé;1;22.06.2026 19:30;9,50;${"/".repeat(90)}`), profile, BERLIN);
    expect(problems).toEqual([]);
    expect(servings).toHaveLength(1);
  });
});

describe("a revision order with no revision column", () => {
  const profile: SalesFileProfile = { ...quotedProfile, revisionSequence: "Guest" };
  const row = (quantity: number, sequence: string) => `7,1,s,W,Wine,${quantity},Sold,12/05/2026,7:30 PM,14,${sequence},c`;

  it("reads 1 and 01 as one revision", async () => {
    const repeat = await reading(lines(QUOTED_HEADINGS, row(1, "1"), row(1, "01"), row(1, "2")), profile, NEW_YORK);
    expect(repeat.servings.map((serving) => serving.revision)).toEqual(["1", "2"]);
    expect(repeat.problems).toMatchObject([{ row: 3, issues: [{ message: expect.stringContaining("counted once") }] }]);
    const clash = await reading(lines(QUOTED_HEADINGS, row(1, "1"), row(2, "01")), profile, NEW_YORK);
    expect(clash.servings).toEqual([]);
    expect(clash.problems.map((problem) => problem.row)).toEqual([2, 3]);
  });
});

describe("files that are refused whole", () => {
  const good = "Rosé;1;22.06.2026 19:30;9,50;x";
  it("over the size, row or serving limit, with what to do", async () => {
    expect(await refusal(new Uint8Array(1_048_577).fill(65), semicolonProfile)).toMatch(/larger than 1 MB. Split it by day/);
    expect(await refusal(lines(SEMICOLON_HEADINGS, ...Array<string>(1_001).fill(good)), semicolonProfile)).toMatch(/1,001 rows.*1,000. Split it by day.*where the time changes/);
    expect(await refusal(lines(SEMICOLON_HEADINGS, ...Array<string>(11).fill(good.replace(";1;", ";500;"))), semicolonProfile)).toMatch(/5,500 servings.*5,000. Split it by day.*where the time changes/);
    expect((await german(...Array<string>(1_000).fill(good))).summary.readRows).toBe(1_000);
  });

  it("but not for servings that are only repeats of one line", async () => {
    const row = "1,1,s,W,Wine,500,Sold,12/05/2026,7:30 PM,14,g,c";
    const { summary } = await reading(lines(QUOTED_HEADINGS, ...Array<string>(11).fill(row)), quotedProfile, NEW_YORK);
    expect(summary).toMatchObject({ rows: 11, readRows: 1, problemRows: 10, servings: 500 });
  });

  it("when a title stands above the headings, with what to do", async () => {
    const file = lines("Sales report", SEMICOLON_HEADINGS, good);
    expect(readSalesHeadings(file)).toMatchObject({ ok: false, problems: [expect.stringContaining("title above them, delete it")] });
    expect(await refusal(file, semicolonProfile)).toContain("title above them, delete it");
  });

  it("when a mapped column is missing or there twice, but not an unmapped one", async () => {
    expect(await refusal(lines("Artikel;Menge;Preis", "a;1;2"), semicolonProfile)).toContain('"Zeit" is not in this file');
    expect(await refusal(lines(`${SEMICOLON_HEADINGS};Menge`, `${good};1`), semicolonProfile)).toContain('more than one column called "Menge"');
    expect(await refusal(lines(`${SEMICOLON_HEADINGS};Kellner`, `${good};1`), semicolonProfile)).toBe("accepted");
  });

  it("when it is empty, has no sales or is not UTF-8", async () => {
    expect(await refusal(bytes("\uFEFF\r\n"), semicolonProfile)).toContain("empty");
    expect(await refusal(lines(SEMICOLON_HEADINGS), semicolonProfile)).toContain("no sales");
    expect(await refusal(Uint8Array.from([0x52, 0x6f, 0x73, 0xe9]), semicolonProfile)).toContain("CSV UTF-8");
  });

  it("when it is UTF-16, with or without its mark", async () => {
    // A blank first line, a "sep=;" line and quoted headings must not hide it.
    const utf16 = (text: string) => Uint8Array.from([...text].flatMap((char) => [char.charCodeAt(0) & 255, char.charCodeAt(0) >> 8]));
    for (const start of ["\uFEFF", "", "\n", "\r\n", "sep=;\r\n", '"Nr";']) {
      const file = utf16(`${start}${SEMICOLON_HEADINGS}\r\n${good}\r\n`);
      expect(readSalesHeadings(file)).toEqual({ ok: false, problems: [expect.stringContaining("CSV UTF-8")] });
      expect(await refusal(file, semicolonProfile)).toContain("CSV UTF-8");
    }
  });

  it("when a heading holds a bad character below a line that names the separator", async () => {
    const file = lines("sep=;", SEMICOLON_HEADINGS.replace("Kellner", "Kell\u0000ner"), good);
    expect(readSalesHeadings(file)).toMatchObject({ ok: false, problems: [expect.stringContaining("CSV UTF-8")] });
    expect(await refusal(file, semicolonProfile)).toContain("CSV UTF-8");
  });

  it.each(["\n", "\r\n", "\r"])("but not for one bad character in one sale, with rows ending in %j", async (end) => {
    const file = (bad: string) => bytes([SEMICOLON_HEADINGS, good, bad].join(end));
    const mapped = file(good.replace("Rosé", "Ro\u0000sé"));
    expect(readSalesHeadings(mapped)).toMatchObject({ ok: true, separator: ";" });
    const { problems, summary } = await reading(mapped, semicolonProfile, BERLIN);
    expect(problems).toMatchObject([{ row: 3, issues: [{ field: "itemLabel" }] }]);
    expect(summary).toMatchObject({ rows: 2, readRows: 1, problemRows: 1 });
    expect((await reading(file(good.replace(";x", ";\u0000")), semicolonProfile, BERLIN)).summary).toMatchObject({ readRows: 2, problemRows: 0 });
  });

  it("for the quote mark, and not the letters, when a stray one joins a bad sale to the headings", async () => {
    const file = lines('Artikel;Menge;"Zeit', "Ro\u0000sé;1;x");
    for (const result of [readSalesHeadings(file), await readSalesFile(file, semicolonProfile, BERLIN)]) {
      expect(result).toMatchObject({ ok: false, problems: [expect.stringContaining("never closed")] });
    }
  });

  it("when the separator can't be told, unless the person says", () => {
    expect(readSalesHeadings(lines("a,b;c"))).toMatchObject({ ok: false, problems: [expect.stringContaining("Choose which one")] });
    expect(readSalesHeadings(lines("a,b;c"), ";")).toMatchObject({ ok: true, headings: ["a,b", "c"] });
    expect(readSalesHeadings(lines("only"))).toMatchObject({ ok: false });
  });
});
