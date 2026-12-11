// P1 — validate-bulk-import.ts round-4 and round-5 critic fixes: PASS
// preconditions, manifest handling, encoding fidelity, numeric coercion.
// Split out of validate-bulk-import.test.ts. See validate-bulk-import.helpers.ts
// for the shared fixtures and CLI runners.

import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  detectEncodingIssue,
  detectDuplicateHeaderMappings,
  detectNumericCoercions,
} from "../../../scripts/validate-bulk-import";
import { type CanonicalHeader } from "@/domains/import/constants";
import {
  CANONICAL_HEADER,
  validRow,
  HEADER_COLUMNS,
  rowFields,
  runValidator,
  tmp,
  makeCleanCsv,
  baseCleanManifest,
  cleanupTempDirs,
} from "./validate-bulk-import.helpers";

afterAll(cleanupTempDirs);

// ---------------------------------------------------------------------------
// Round-4 gauntlet critic fixes. Three straight rounds found the same class
// of bug: this tool printed PASS on a file it hadn't meaningfully read.
// Round 4's fix is a single named list of PASS preconditions (see
// PASS_PRECONDITIONS in validate-bulk-import.ts) plus one guard function
// that evaluates all of them — every test below either targets one of the
// five specific defects the round-4 critic named, or (in the completeness
// block further down) proves every entry in that list independently causes
// a non-PASS. All still drive the shipped CLI as a subprocess.
// ---------------------------------------------------------------------------


describe("validate-bulk-import.ts — header followed only by blank lines is never a PASS (round-4 defect #1, CRITICAL)", () => {
  it("a valid header followed only by blank lines exits non-zero instead of a false PASS with zero rows", () => {
    const d = tmp();
    const csvPath = join(d, "header-then-blanks.csv");
    writeFileSync(csvPath, CANONICAL_HEADER + "\n".repeat(5));

    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    // The round-3 bug: dataRecords.length (raw logical records) was > 0
    // here, so the old guard passed. The fix checks non-blank count.
    expect(result.stdout).toMatch(/Rows parsed:\s+0\b/);
    expect(result.stdout).toMatch(/Blank lines skipped:\s+3\b/);
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
    expect(result.stdout).toContain("=== RESULT: FAIL ===");
    expect(result.stdout).toContain("all of which are blank");
  }, 15_000);
});

describe("validate-bulk-import.ts — manifest verification fails CLOSED, not open (round-4 defect #2, HIGH)", () => {
  it('an explicitly specified manifest path that does not exist is a hard failure, not "no manifest"', () => {
    const d = tmp();
    const { csvPath } = makeCleanCsv(d);
    const missingManifestPath = join(d, "ghost.manifest.json");

    const result = runValidator(csvPath, missingManifestPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
    expect(result.stdout).toContain("explicitly specified but does not exist");
    expect(result.stdout).not.toContain("(none found — skipping ground-truth assertions)");
  }, 15_000);

  it("any syntactically valid JSON that isn't OUR manifest shape (e.g. package.json) is refused, not silently accepted", () => {
    const d = tmp();
    const { csvPath } = makeCleanCsv(d);
    const packageJsonPath = join(process.cwd(), "package.json");

    const result = runValidator(csvPath, packageJsonPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
    expect(result.stdout).toContain("not a recognized partner-cellar manifest");
    // The ground-truth checks must be visibly SKIPPED, never silently vanished.
    expect(result.stdout).toContain("SKIPPED — the supplied manifest failed validation");
  }, 15_000);
});

describe("validate-bulk-import.ts — malformed manifest JSON fails cleanly, not with a stack trace (round-4 defect #3, MEDIUM)", () => {
  it("invalid JSON in the manifest file produces a clean diagnosed failure and exit 1, not an uncaught exception", () => {
    const d = tmp();
    const { csvPath } = makeCleanCsv(d);
    const manifestPath = join(d, "broken.manifest.json");
    writeFileSync(manifestPath, "{ this is not valid JSON ");

    const result = runValidator(csvPath, manifestPath);
    expect(result.status).toBe(1); // clean fail-closed exit code, not a crash
    expect(result.stdout).toContain("=== done ===");
    expect(result.stdout).toContain("=== RESULT: FAIL ===");
    expect(result.stdout).toContain("is not valid JSON");
    expect(result.stderr).not.toMatch(/at Object\.<anonymous>/);
    expect(result.stderr).not.toContain("SyntaxError");
  }, 15_000);
});

describe("validate-bulk-import.ts — unwritable failures.json warns without losing the completed summary (round-4 defect #4, MEDIUM)", () => {
  it("reports the full validation summary and RESULT line even when the failures.json path cannot be written", () => {
    const d = tmp();
    const invalidCount = 3;
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < invalidCount; i++) lines.push(validRow(`Producer ${i}`, ""));
    const csvPath = join(d, "unwritable-report.csv");
    writeFileSync(csvPath, lines.join("\n") + "\n");

    // Force the write to fail deterministically and portably: put a
    // DIRECTORY at the exact path the script will writeFileSync() to
    // (EISDIR) — unlike chmod, this can't be bypassed by running as root.
    const failuresPath = join(d, "unwritable-report.failures.json");
    mkdirSync(failuresPath);

    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0); // the CSV itself is genuinely invalid — unaffected by the report I/O problem
    expect(result.stdout).toMatch(new RegExp(`Rows invalid:\\s+${invalidCount}\\b`));
    expect(result.stdout).toContain("=== RESULT: FAIL ===");
    expect(result.stdout).toContain("=== done ==="); // proves the script ran to completion, not a mid-report crash
    expect(result.stderr).toContain("WARNING: could not write failure report");
    expect(existsSync(failuresPath)).toBe(true); // still a directory — untouched, not silently replaced
  }, 15_000);
});

describe("validate-bulk-import.ts — a passing rerun cleans up a stale failures.json (round-4 defect #5, LOW)", () => {
  it("removes a leftover failures.json from a previous failing run once the CSV passes cleanly", () => {
    const d = tmp();
    const { csvPath } = makeCleanCsv(d);
    const failuresPath = join(d, "clean.failures.json");
    writeFileSync(failuresPath, JSON.stringify({ csv: csvPath, total_untagged_failures: 2, failures: [] }, null, 2));
    expect(existsSync(failuresPath)).toBe(true);

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");
    expect(result.stdout).toContain("Removed stale failure report from a previous run");
    expect(existsSync(failuresPath)).toBe(false);
  }, 15_000);
});

// ---------------------------------------------------------------------------
// Round-5 gauntlet critic fixes. Round 4 built a sound single-verdict
// architecture but answered the wrong question: it checked "did this run
// match the selected checks" rather than "will this partner file genuinely
// import faithfully." Every fix below closes one specific way this tool
// used to certify a file the real importer would reject or corrupt — see
// each precondition's own comment in validate-bulk-import.ts for the full
// reasoning. Every test drives the SHIPPED CLI as a subprocess, per the
// file's own convention, with the exit code AND the specific reported
// reason asserted.
// ---------------------------------------------------------------------------

describe("validate-bulk-import.ts — encoding fidelity matrix (round-5 CRITICAL fix)", () => {
  const HEADER_ROW = `${CANONICAL_HEADER}\n`;

  it("valid UTF-8 (including non-ASCII characters) parses and validates cleanly", () => {
    const d = tmp();
    const csvPath = join(d, "valid-utf8.csv");
    writeFileSync(csvPath, `${HEADER_ROW}${validRow("Château Léveque", "Cuvée Spéciale")}\n`, "utf8");
    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  });

  it("invalid UTF-8 byte sequences are detected and block PASS instead of silently becoming U+FFFD", () => {
    const d = tmp();
    const csvPath = join(d, "invalid-utf8.csv");
    const template = `${HEADER_ROW}${rowFields({ producer: "P1", name: "BADBYTE", quantity: "1" })}\n`;
    const bytes = Buffer.from(template, "utf8");
    bytes[template.indexOf("BADBYTE")] = 0xff; // never valid UTF-8, in any position.
    writeFileSync(csvPath, bytes);

    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("not valid UTF-8");
    expect(result.stdout).toContain("U+FFFD");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
    // The tool must never even attempt to report row statistics computed
    // over data it knows it cannot trust.
    expect(result.stdout).not.toMatch(/Rows parsed:\s+1\b/);
  });

  it("a UTF-8 BOM at the start of the file is still accepted (unchanged, pre-existing behavior)", () => {
    const d = tmp();
    const csvPath = join(d, "utf8-bom.csv");
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const body = Buffer.from(`${HEADER_ROW}${validRow("P1", "Wine One")}\n`, "utf8");
    writeFileSync(csvPath, Buffer.concat([bom, body]));
    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  });

  it("UTF-16LE with a byte-order mark is detected and refused instead of silently interleaving NUL bytes", () => {
    const d = tmp();
    const csvPath = join(d, "utf16le.csv");
    const text = `${HEADER_ROW}${validRow("P1", "Wine One")}\n`;
    const bom = Buffer.from([0xff, 0xfe]);
    const body = Buffer.from(text, "utf16le");
    writeFileSync(csvPath, Buffer.concat([bom, body]));

    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("UTF-16LE byte-order mark");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("UTF-16BE with a byte-order mark is detected and refused", () => {
    const d = tmp();
    const csvPath = join(d, "utf16be.csv");
    const text = `${HEADER_ROW}${validRow("P1", "Wine One")}\n`;
    // Node has no built-in "utf16be" Buffer encoding — byte-swap the LE
    // encoding pairwise to get big-endian bytes.
    const le = Buffer.from(text, "utf16le");
    const be = Buffer.alloc(le.length);
    for (let i = 0; i < le.length; i += 2) {
      be[i] = le[i + 1];
      be[i + 1] = le[i];
    }
    const bom = Buffer.from([0xfe, 0xff]);
    writeFileSync(csvPath, Buffer.concat([bom, be]));

    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("UTF-16BE byte-order mark");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("Latin-1/Windows-1252 high bytes are detected as invalid UTF-8 and reported with a decoding hint", () => {
    const d = tmp();
    const csvPath = join(d, "latin1.csv");
    const template = `${HEADER_ROW}${rowFields({ producer: "P1", name: "CHATEAUX", quantity: "1" })}\n`;
    const bytes = Buffer.from(template, "utf8");
    // 0xE9 is Latin-1 for "é" but is a UTF-8 continuation byte with no
    // valid lead byte before it here — invalid UTF-8, plausible Latin-1.
    bytes[template.indexOf("CHATEAUX")] = 0xe9;
    writeFileSync(csvPath, bytes);

    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("not valid UTF-8");
    expect(result.stdout).toContain("Latin-1/Windows-1252");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("a file that genuinely, validly contains a U+FFFD character in its source bytes is NOT flagged (distinguishes real from introduced)", () => {
    const d = tmp();
    const csvPath = join(d, "genuine-fffd.csv");
    // U+FFFD encoded as its own valid UTF-8 bytes (EF BF BD) — this is data
    // the partner's file genuinely contains, not something decoding
    // introduced. A fatal UTF-8 decode of this never throws.
    writeFileSync(csvPath, `${HEADER_ROW}${validRow("P1", "Wine � One")}\n`, "utf8");
    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");
    expect(result.stdout).not.toContain("not valid UTF-8");
  });

  it("detectEncodingIssue() unit coverage: null for faithful UTF-8, non-null for each broken case", () => {
    expect(detectEncodingIssue(Buffer.from("plain ascii", "utf8"))).toBeNull();
    expect(detectEncodingIssue(Buffer.from("café", "utf8"))).toBeNull();
    expect(detectEncodingIssue(Buffer.from("has a genuine � in it", "utf8"))).toBeNull();
    expect(detectEncodingIssue(Buffer.from([0xff, 0xfe, 0x41, 0x00]))?.kind).toBe("utf16le_bom");
    expect(detectEncodingIssue(Buffer.from([0xfe, 0xff, 0x00, 0x41]))?.kind).toBe("utf16be_bom");
    expect(detectEncodingIssue(Buffer.from([0xff]))?.kind).toBe("invalid_utf8");
  });
});

describe("validate-bulk-import.ts — real-world literal forms are deliberate parses, not coercions (Sol audit 2026-08-27 finding 1)", () => {
  it("PASSes a producer-less export with $-comma costs and unit-suffixed volumes, with zero coercion flags", () => {
    // The exact shape of the first real partner export: no producer
    // column, "Cost Price " with a trailing space and dollar strings,
    // "Volume" with unit suffixes, NV vintages. The oracle must agree
    // with the production validator that these are clean — before this
    // fix it flagged "750ml"/"1.5L"/"45,50" as parseInt/parseFloat
    // prefix-coercion risks and failed files production accepts.
    const d = tmp();
    const csvPath = join(d, "real-world-export.csv");
    const lines = [
      "Vintage,Volume,Wine Name,Quantity,Cost Price ,Total Cost Price",
      '2018,,A.F. Gros Richebourg Grand Cru,3,"$2,034.00","$6,102.00"',
      "NV,1.5L,A.Lamblot Intuition,1,$135.00,$135.00",
      '2006,75cl,Chateau Climens Barsac,2,"45,50","91,00"',
      '2015,750ml,Sine Qua Non Syrah,1,"123,456.89","123,456.89"',
    ];
    writeFileSync(csvPath, lines.join("\n") + "\n");

    const result = runValidator(csvPath);
    expect(result.stdout).toMatch(/Rows valid:\s+4\b/);
    expect(result.stdout).not.toContain("silently truncated");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  });
});

describe("validate-bulk-import.ts — silent numeric-text coercion (round-5 CRITICAL fix, now fixed at the source by P3's C18 fix)", () => {
  it("P3 C18 fix confirmed via the independent oracle: trailing-garbage numeric text is now REJECTED outright by the real row-validator, never silently coerced into a 'valid' row", () => {
    // This test used to pin the PRE-FIX behavior (the coerced, silently-
    // altered values printing as a VALID distinct variant key and PASSing
    // — see git history for the exact prior assertions). P3 (db audit
    // 2026-08-23, C18) fixed the underlying defect directly in
    // src/domains/import/row-validator.ts: every numeric field is now
    // tested against a whole-string literal regex BEFORE Number.parseInt/
    // parseFloat ever runs, so '2015xyz'/'750mlx'/'3abc'/'12.34USD' are
    // field errors, not silently-coerced-and-accepted values. ('750ml'
    // itself graduated to a recognized whole-string volume literal,
    // 2026-08-27 — parsed deliberately, never prefix-coerced.) Proof this
    // is a real fix, not a mocked assertion: this test drives the SHIPPED
    // oracle CLI as a real subprocess (runValidator), which calls the
    // REAL production validateRow() — the "Sample invalid-row reasons"
    // output below is validateRow()'s own error messages, verbatim.
    const d = tmp();
    const csvPath = join(d, "coerced.csv");
    const row = rowFields({
      producer: "Acme",
      name: "Wine A",
      vintage: "2015xyz",
      size_ml: "750mlx",
      quantity: "3abc",
      unit_cost: "12.34USD",
    });
    writeFileSync(csvPath, `${CANONICAL_HEADER}\n${row}\n`);

    const result = runValidator(csvPath);
    // The coerced, silently-altered variant key must NEVER appear now —
    // if it did, that would mean C18 regressed and the row is once again
    // being silently accepted with a fabricated value.
    expect(result.stdout).not.toContain("Acme|Wine A|2015|750");
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
    expect(result.stdout).toMatch(/Rows invalid:\s+1/);
    // Vintage's whole-string guard was folded into normalizeVintage at
    // P2/P3 integration; row-validator maps any normalizeVintage throw to
    // its single year-range message. The rejection (not the wording) is
    // C18's guarantee — the variant-key assertion above is the real check.
    expect(result.stdout).toContain("vintage: Vintage must be a year between 1900 and");
    expect(result.stdout).toContain("size_ml: Bottle size must be whole ml (e.g. 750) or a volume like 750ml, 75cl, or 1.5L.");
    expect(result.stdout).toContain("quantity: Quantity must be a whole number, with no other characters.");
    expect(result.stdout).toContain("unit_cost: Unit cost must be a number (a currency symbol and thousands separators are OK).");
  });

  it("a row whose coercion ALSO fails its own range check is already caught by the existing tagged/untagged machinery — not double-flagged", () => {
    // "202X" (one of the fixture generator's own bad_vintage_text texts)
    // parses via Number.parseInt to 202, which fails the MIN_VINTAGE range
    // check on its own — the row is already invalid for a real, visible
    // reason, so no_silent_numeric_coercion correctly does not ALSO fire.
    const d = tmp();
    const csvPath = join(d, "still-invalid.csv");
    const row = rowFields({ producer: "P1", name: "Wine One", vintage: "202X", quantity: "1" });
    writeFileSync(csvPath, `${CANONICAL_HEADER}\n${row}\n`);
    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Number.parseInt/parseFloat");
  });

  it("detectNumericCoercions() unit coverage", () => {
    const columnToField = new Map<number, CanonicalHeader>([
      [0, "producer"],
      [1, "name"],
      [2, "vintage"],
      [3, "quantity"],
      [4, "unit_cost"],
    ]);
    const risks = detectNumericCoercions(["Acme", "Wine A", "2015xyz", "3abc", "12.34USD"], columnToField);
    expect(risks).toEqual([
      { field: "vintage", raw: "2015xyz", coercedTo: "2015" },
      { field: "quantity", raw: "3abc", coercedTo: "3" },
      { field: "unit_cost", raw: "12.34USD", coercedTo: "12.34" },
    ]);
    // Clean, fully-valid numeric text produces no risks at all.
    expect(detectNumericCoercions(["Acme", "Wine A", "2015", "3", "12.34"], columnToField)).toEqual([]);
    // Pure garbage (no valid numeric prefix at all) is NOT a coercion risk —
    // Number.parseInt/parseFloat return NaN, so row-validator already
    // rejects it honestly with a real error.
    expect(detectNumericCoercions(["Acme", "Wine A", "banana", "3", "12.34"], columnToField)).toEqual([]);
  });
});

describe("validate-bulk-import.ts — corrupted manifest ground truth is reconciled against the real CSV (round-5 CRITICAL fix)", () => {
  it("a manifest's clean_row_count/dirty_row_count that don't sum to total_rows blocks PASS", () => {
    const d = tmp();
    const { csvPath, buffer } = makeCleanCsv(d);
    const manifestPath = join(d, "m.json");
    writeFileSync(manifestPath, JSON.stringify(baseCleanManifest(buffer, { clean_row_count: 999 })));
    const result = runValidator(csvPath, manifestPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("manifest.clean_row_count (999) + manifest.dirty_row_count (0) = 999");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("a manifest's dirty_row_count that disagrees with the actual length of dirty_rows blocks PASS", () => {
    const d = tmp();
    const { csvPath, buffer } = makeCleanCsv(d);
    const manifestPath = join(d, "m.json");
    writeFileSync(
      manifestPath,
      JSON.stringify(baseCleanManifest(buffer, { dirty_row_count: 1, clean_row_count: 2 })),
    );
    const result = runValidator(csvPath, manifestPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("manifest.dirty_row_count (1) does not match the length of manifest.dirty_rows (0)");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("a manifest's columns field that doesn't match the CSV's actual header row blocks PASS", () => {
    const d = tmp();
    const { csvPath, buffer } = makeCleanCsv(d);
    const manifestPath = join(d, "m.json");
    writeFileSync(
      manifestPath,
      JSON.stringify(baseCleanManifest(buffer, { columns: [...HEADER_COLUMNS.slice(0, -1), "bogus_column"] })),
    );
    const result = runValidator(csvPath, manifestPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("does not match the CSV's actual header row");
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("a genuinely correct manifest (all ground-truth fields reconciled) still PASSes — no false positives", () => {
    const d = tmp();
    const { csvPath, buffer } = makeCleanCsv(d);
    const manifestPath = join(d, "m.json");
    writeFileSync(manifestPath, JSON.stringify(baseCleanManifest(buffer)));
    const result = runValidator(csvPath, manifestPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  });
});

describe("validate-bulk-import.ts — duplicate canonical header mapping is refused, not first-wins (round-5 HIGH fix)", () => {
  it("two columns both mapping to the same canonical field (producer/winery) blocks PASS", () => {
    const d = tmp();
    const csvPath = join(d, "duplicate-header.csv");
    writeFileSync(csvPath, "producer,winery,name,quantity\nAcme,Acme Winery,Wine A,3\n");
    const result = runValidator(csvPath);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('"producer" <- columns ["producer", "winery"]');
    expect(result.stdout).not.toContain("=== RESULT: PASS ===");
  });

  it("detectDuplicateHeaderMappings() unit coverage: no false positive when every column maps uniquely", () => {
    expect(detectDuplicateHeaderMappings(CANONICAL_HEADER.split(","))).toEqual([]);
    expect(detectDuplicateHeaderMappings(["producer", "winery", "name", "quantity"])).toEqual([
      { field: "producer", columns: ["producer", "winery"] },
    ]);
    // Columns that don't map to any canonical field at all (e.g. --extras'
    // barcode/supplier/acquisition_date/purchase_price) are never flagged.
    expect(detectDuplicateHeaderMappings(["producer", "name", "quantity", "barcode", "supplier"])).toEqual([]);
  });
});

describe("validate-bulk-import.ts — a non-array dirty_rows/nv_literal_rows fails by verdict, not by crashing (round-5 MEDIUM fix)", () => {
  it("manifest.dirty_rows present but not an array produces a clean FAIL, not an uncaught TypeError", () => {
    const d = tmp();
    const { csvPath, buffer } = makeCleanCsv(d);
    const manifestPath = join(d, "m.json");
    writeFileSync(manifestPath, JSON.stringify(baseCleanManifest(buffer, { dirty_rows: "not-an-array" })));

    const result = runValidator(csvPath, manifestPath);
    expect(result.status).toBe(1); // clean fail-closed exit code, not a crash
    expect(result.stdout).toContain("=== done ===");
    expect(result.stdout).toContain("=== RESULT: FAIL ===");
    expect(result.stdout).toContain("manifest.dirty_rows is present but is not an array (got string)");
    expect(result.stderr).not.toContain("is not iterable");
    expect(result.stderr).not.toMatch(/TypeError/);
  });

  it("manifest.nv_literal_rows present but not an array produces a clean FAIL, not an uncaught TypeError", () => {
    const d = tmp();
    const { csvPath, buffer } = makeCleanCsv(d);
    const manifestPath = join(d, "m.json");
    writeFileSync(manifestPath, JSON.stringify(baseCleanManifest(buffer, { nv_literal_rows: 42 })));

    const result = runValidator(csvPath, manifestPath);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("=== done ===");
    expect(result.stdout).toContain("=== RESULT: FAIL ===");
    expect(result.stdout).toContain("manifest.nv_literal_rows is present but is not an array (got number)");
    expect(result.stderr).not.toContain("is not iterable");
    expect(result.stderr).not.toMatch(/TypeError/);
  });
});
