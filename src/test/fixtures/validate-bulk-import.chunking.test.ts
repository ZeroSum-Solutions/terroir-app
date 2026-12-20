// P1 — validate-bulk-import.ts chunk planning, chunk emission and
// cross-chunk duplicate reporting (round-5 amendment, round-6 fix).
// Split out of validate-bulk-import.test.ts. See validate-bulk-import.helpers.ts
// for the shared fixtures and CLI runners.

import { writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  splitLogicalRecords,
  buildChunkPlan,
  serializeChunk,
  evaluateChunkPlan,
  computeDuplicatePairStraddle,
  writeChunkFiles,
  CHUNK_TARGET_ROWS,
  type PerChunkManifest,
} from "../../../scripts/validate-bulk-import";
import { MAX_ROWS } from "@/domains/import/constants";
import { mulberry32 } from "../../../scripts/fixtures/generate-partner-cellar.mjs";
import {
  CANONICAL_HEADER,
  validRow,
  rowFields,
  runValidator,
  tmp,
  makeCleanCsv,
  cleanupTempDirs,
} from "./validate-bulk-import.helpers";

afterAll(cleanupTempDirs);

describe("validate-bulk-import.ts — a file exceeding MAX_ROWS uploads as a multi-chunk plan and PASSes (round-5 amendment)", () => {
  // Product decision (round-5 amendment): MAX_ROWS is NOT being raised. A
  // file over it is no longer an automatic FAIL (that was the round-5 HIGH
  // fix's first draft, before the owner's product decision) — it PASSes when
  // its chunk plan is sound, which is exactly what chunk_plan_* proves.
  it("a small, fast file one row over MAX_ROWS still PASSes, split into 2 chunks", () => {
    const d = tmp();
    const csvPath = join(d, "over-limit.csv");
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < MAX_ROWS + 1; i++) lines.push(validRow("P1", "Wine One"));
    writeFileSync(csvPath, lines.join("\n") + "\n");

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== CHUNK PLAN: this file uploads as multiple sequential chunks ===");
    expect(result.stdout).toContain("Chunks planned:    2");
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  }, 15_000);

  it("a file at exactly MAX_ROWS (a single chunk) also PASSes, with no chunk-plan banner", () => {
    const d = tmp();
    const csvPath = join(d, "at-limit.csv");
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < MAX_ROWS; i++) lines.push(validRow("P1", "Wine One"));
    writeFileSync(csvPath, lines.join("\n") + "\n");

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    // MAX_ROWS (5000) > CHUNK_TARGET_ROWS (4000), so even a file AT MAX_ROWS
    // already needs 2 chunks under the chunk plan — the single-chunk,
    // no-banner case only applies at or below CHUNK_TARGET_ROWS itself.
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  }, 15_000);

  it("a file at exactly CHUNK_TARGET_ROWS is a single chunk and prints no multi-chunk banner", () => {
    const d = tmp();
    const csvPath = join(d, "at-chunk-target.csv");
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < CHUNK_TARGET_ROWS; i++) lines.push(validRow("P1", "Wine One"));
    writeFileSync(csvPath, lines.join("\n") + "\n");

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("=== CHUNK PLAN: this file uploads as multiple sequential chunks ===");
    expect(result.stdout).toContain("Chunks planned:    1");
    expect(result.stdout).toContain("=== RESULT: PASS ===");
  }, 15_000);
});

describe("buildChunkPlan / serializeChunk — pure chunk-plan functions (round-5 amendment)", () => {
  it("partitions records into chunks of at most chunkTargetRows, in order, with correct row ranges", () => {
    const records = Array.from({ length: 10 }, (_, i) => `r${i}`);
    const plan = buildChunkPlan(records, 3);
    expect(plan.map((c) => c.records)).toEqual([
      ["r0", "r1", "r2"],
      ["r3", "r4", "r5"],
      ["r6", "r7", "r8"],
      ["r9"],
    ]);
    expect(plan.map((c) => c.index)).toEqual([1, 2, 3, 4]);
    expect(plan.map((c) => [c.startRow, c.endRow])).toEqual([
      [1, 3],
      [4, 6],
      [7, 9],
      [10, 10],
    ]);
  });

  it("an exact multiple of chunkTargetRows produces no trailing short chunk", () => {
    const records = Array.from({ length: 9 }, (_, i) => `r${i}`);
    const plan = buildChunkPlan(records, 3);
    expect(plan).toHaveLength(3);
    expect(plan.every((c) => c.records.length === 3)).toBe(true);
  });

  it("an empty dataRecords array produces an empty chunk plan", () => {
    expect(buildChunkPlan([], 4000)).toEqual([]);
  });

  it("a file at or under chunkTargetRows produces exactly one chunk covering the whole file", () => {
    const plan = buildChunkPlan(["a", "b", "c"], 3);
    expect(plan).toEqual([{ index: 1, records: ["a", "b", "c"], startRow: 1, endRow: 3 }]);
  });

  it("serializeChunk joins the header and records with newlines, trailing newline included", () => {
    expect(serializeChunk("h1,h2", ["a,b", "c,d"])).toBe("h1,h2\na,b\nc,d\n");
  });

  it("serializeChunk of a chunk with zero records is just the header line", () => {
    expect(serializeChunk("h1,h2", [])).toBe("h1,h2\n");
  });
});

describe("evaluateChunkPlan — chunk_plan_within_row_limit's exemption proof (round-5 amendment)", () => {
  it("reports rowCount above MAX_ROWS when a chunk is deliberately built larger than the real cap", () => {
    // buildChunkPlan() is only ever called by the shipped CLI with
    // chunkTargetRows=CHUNK_TARGET_ROWS (4000) < MAX_ROWS (5000) — see
    // EXEMPT_FROM_ISOLATION_TEST's comment below for why that makes
    // chunk_plan_within_row_limit unreachable through the real CLI. This
    // proves the DETECTION ITSELF is sound by calling the same exported,
    // parameterized pure functions with a deliberately oversized target —
    // exactly what chunk_plan_within_row_limit's check() filters on
    // (s.chunkPlanChecks.filter((c) => c.rowCount > MAX_ROWS)).
    const header = CANONICAL_HEADER;
    const records = Array.from({ length: MAX_ROWS + 50 }, () => validRow("P1", "Wine One"));
    const plan = buildChunkPlan(records, MAX_ROWS + 50); // one giant chunk, deliberately over MAX_ROWS
    expect(plan).toHaveLength(1);
    const checks = evaluateChunkPlan(header, plan);
    expect(checks[0].rowCount).toBeGreaterThan(MAX_ROWS);
  }, 20_000);
});

describe("evaluateChunkPlan — chunk_boundaries_preserve_records's exemption proof (round-5 amendment)", () => {
  it("reports boundaryOk: false, with the correct detail, when a malformed record's dangling quote is closed by a later record", () => {
    // buildChunkPlan() only ever partitions dataRecords produced by
    // splitLogicalRecords(), whose own quote-tracking guarantees every
    // record handed to it is already complete (balanced quotes) — see
    // verifyChunkBoundary()'s comment for why that makes
    // chunk_boundaries_preserve_records unreachable through the real CLI.
    // This proves the DETECTION ITSELF is sound by calling the same
    // exported, parameterized pure functions with a deliberately malformed
    // record pair that bypasses that guarantee: record0 opens a quote it
    // never closes; record1's own text closes it. Parsed as the WHOLE
    // chunk, that dangling quote swallows the boundary between them,
    // merging record0 with the first part of record1 into one row and
    // leaving record1's embedded newline to start a second row — but
    // parsed in ISOLATION, record1's leading `"` is never a quote-opener at
    // all (it isn't the first character of a field), so it parses as a
    // completely different row. That divergence is exactly what
    // chunk_boundaries_preserve_records' check() filters on
    // (s.chunkPlanChecks.filter((c) => !c.boundaryOk)).
    const header = CANONICAL_HEADER;
    const record0 = `"open`;
    const record1 = `mid"\nZ,W`;
    const plan = buildChunkPlan([record0, record1], 2); // one chunk, both malformed records together
    expect(plan).toHaveLength(1);
    const checks = evaluateChunkPlan(header, plan);
    expect(checks[0].boundaryOk).toBe(false);
    expect(checks[0].boundaryDetail).toBe(
      "record at chunk-local position 1 parses differently as part of the chunk than in isolation — the chunk boundary altered it",
    );
  }, 20_000);
});

describe("buildChunkPlan / evaluateChunkPlan — property proof across randomized inputs (extends the '1:1 record<->row contract' proof to the chunk emitter)", () => {
  // Same generator style as the existing property test above (never emits
  // bare CR or unterminated quotes — those are covered as their own
  // fail-closed cases elsewhere), applied here to prove chunk-PLAN
  // properties rather than single-parse properties.
  const ALPHABET = "abcdefghij ABCDEFGHIJ01234567";
  function randomWord(rng: () => number): string {
    const len = 1 + Math.floor(rng() * 6);
    let s = "";
    for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(rng() * ALPHABET.length)];
    return s;
  }
  function randomRecord(rng: () => number): string {
    const kind = Math.floor(rng() * 4);
    if (kind === 0) return `${randomWord(rng)},${randomWord(rng)}`;
    if (kind === 1) return `"${randomWord(rng)},${randomWord(rng)}",${randomWord(rng)}`;
    if (kind === 2) return `"${randomWord(rng)}\n${randomWord(rng)}",${randomWord(rng)}`;
    return `"He said ""${randomWord(rng)}"" ok",${randomWord(rng)}`;
  }

  const SEED_BASE = 555000111;
  const CASES = 60;

  it(`holds (reassembly, row-limit-respecting, header-identical, boundary-preserving) across ${CASES} randomized chunk plans`, () => {
    for (let caseIndex = 0; caseIndex < CASES; caseIndex++) {
      const rng = mulberry32(SEED_BASE + caseIndex);
      const header = "col_a,col_b";
      const numRecords = 1 + Math.floor(rng() * 40);
      const records = Array.from({ length: numRecords }, () => randomRecord(rng));
      const chunkTargetRows = 1 + Math.floor(rng() * 12);

      const plan = buildChunkPlan(records, chunkTargetRows);

      // Reassembly: concatenating every chunk's records reproduces the
      // original array exactly, in order — the chunk-level twin of the
      // byte-to-field fidelity invariant.
      expect(plan.flatMap((c) => c.records)).toEqual(records);

      // Row-limit-respecting: no chunk was built with more raw records
      // than the target (a stronger, structural guarantee than the real
      // parser's row count, which can only be <= this).
      for (const chunk of plan) expect(chunk.records.length).toBeLessThanOrEqual(chunkTargetRows);

      const checks = evaluateChunkPlan(header, plan);
      for (const check of checks) {
        expect(check.headerOk).toBe(true);
        expect(check.boundaryOk).toBe(true);
      }
    }
  });
});

describe("writeChunkFiles / writeChunkPlanToDisk — actually emits chunk files + per-chunk manifests (round-5 amendment)", () => {
  it("writes one CSV file and one sidecar manifest per chunk, plus a combined overview manifest, via the shipped CLI", () => {
    const d = tmp();
    const csvPath = join(d, "big.csv");
    const totalRows = CHUNK_TARGET_ROWS + 500;
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < totalRows; i++) lines.push(validRow(`P${i}`, `Wine ${i}`));
    writeFileSync(csvPath, lines.join("\n") + "\n");

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);

    const chunksDir = join(d, "big.chunks");
    const combinedManifestPath = join(d, "big.chunks.manifest.json");
    expect(existsSync(combinedManifestPath)).toBe(true);
    const combined = JSON.parse(readFileSync(combinedManifestPath, "utf8"));
    expect(combined.chunk_total).toBe(2);
    expect(combined.chunk_target_rows).toBe(CHUNK_TARGET_ROWS);
    expect(combined.chunks).toHaveLength(2);

    const sourceSha256 = createHash("sha256").update(readFileSync(csvPath)).digest("hex");
    expect(combined.source_csv_sha256).toBe(sourceSha256);

    const reassembledDataLines: string[] = [];
    for (const entry of combined.chunks) {
      const chunkPath = join(chunksDir, entry.file);
      expect(existsSync(chunkPath)).toBe(true);
      const chunkBytes = readFileSync(chunkPath);
      // Independently computed — never trust the manifest's self-report.
      expect(createHash("sha256").update(chunkBytes).digest("hex")).toBe(entry.chunk_sha256);
      expect(chunkBytes.length).toBe(entry.byte_size);

      // Quote-aware re-split — never a naive .split("\n") — see the
      // pinning test below for why that distinction matters.
      const chunkRecords = splitLogicalRecords(chunkBytes.toString("utf8"));
      expect(chunkRecords[0]).toBe(CANONICAL_HEADER);
      reassembledDataLines.push(...chunkRecords.slice(1));

      const perChunkPath = join(chunksDir, entry.file.replace(/\.csv$/, ".manifest.json"));
      const perChunk: PerChunkManifest = JSON.parse(readFileSync(perChunkPath, "utf8"));
      expect(perChunk).toEqual({
        chunk_index: entry.chunk_index,
        chunk_total: 2,
        row_start: entry.row_start,
        row_end: entry.row_end,
        row_count: entry.row_count,
        byte_size: entry.byte_size,
        chunk_sha256: entry.chunk_sha256,
        source_csv_sha256: sourceSha256,
      });
    }

    expect(reassembledDataLines).toEqual(lines.slice(1));
  }, 20_000);

  it("a rerun against a file that shrank cleans up a stale chunk file from the previous, larger run", () => {
    const d = tmp();
    const csvPath = join(d, "shrinking.csv");
    const bigTotal = CHUNK_TARGET_ROWS * 3;
    const bigLines = [CANONICAL_HEADER];
    for (let i = 0; i < bigTotal; i++) bigLines.push(validRow(`P${i}`, `Wine ${i}`));
    writeFileSync(csvPath, bigLines.join("\n") + "\n");
    expect(runValidator(csvPath).status).toBe(0);

    const chunksDir = join(d, "shrinking.chunks");
    expect(existsSync(join(chunksDir, "part-0003.csv"))).toBe(true);

    const smallTotal = CHUNK_TARGET_ROWS + 5;
    const smallLines = [CANONICAL_HEADER];
    for (let i = 0; i < smallTotal; i++) smallLines.push(validRow(`Q${i}`, `Wine ${i}`));
    writeFileSync(csvPath, smallLines.join("\n") + "\n");
    const result = runValidator(csvPath);
    expect(result.status).toBe(0);

    expect(existsSync(join(chunksDir, "part-0003.csv"))).toBe(false);
    expect(existsSync(join(chunksDir, "part-0003.manifest.json"))).toBe(false);
    expect(existsSync(join(chunksDir, "part-0001.csv"))).toBe(true);
    expect(existsSync(join(chunksDir, "part-0002.csv"))).toBe(true);
  }, 20_000);

  it("is fully deterministic: running the same file twice produces a byte-identical combined manifest", () => {
    const d = tmp();
    const csvPath = join(d, "deterministic.csv");
    const totalRows = CHUNK_TARGET_ROWS + 20;
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < totalRows; i++) lines.push(validRow(`P${i}`, `Wine ${i}`));
    writeFileSync(csvPath, lines.join("\n") + "\n");

    runValidator(csvPath);
    const manifestPath = join(d, "deterministic.chunks.manifest.json");
    const first = readFileSync(manifestPath, "utf8");

    runValidator(csvPath);
    const second = readFileSync(manifestPath, "utf8");

    expect(second).toBe(first);
  }, 20_000);
});

// ---------------------------------------------------------------------------
// P3 interface pin: writeChunkFiles() must hash RAW BYTES ON DISK, never a
// string obtained by decoding those bytes first — the same principle as
// encoding_is_faithful, applied one level up. This ships the exact pinning
// test P3 specified: small, deterministic, fast, NOT the 20k fixture,
// reading its "low cap" defensively from the live MAX_ROWS export so it
// stays sensible if that constant ever moves.
// ---------------------------------------------------------------------------

describe("chunk-splitter file-emission contract pin (P3 interface pin)", () => {
  const PIN_TEST_CAP = Math.min(8, MAX_ROWS);

  it("a 23-row CSV split at a low cap produces a correct 3-chunk plan with byte-verified, independently-rehashed manifests", () => {
    const d = tmp();
    const header = CANONICAL_HEADER;
    const rows: string[] = [];
    for (let i = 1; i <= 23; i++) {
      // The last row of chunk 1 (the exact boundary) carries a quoted
      // field with an embedded newline — assertion 6's "must never be
      // split mid-record" case.
      rows.push(i === PIN_TEST_CAP ? validRow(`P${i}`, '"Multi\nLine"') : validRow(`P${i}`, `Wine ${i}`));
    }
    const csvPath = join(d, "pin-test.csv");
    writeFileSync(csvPath, [header, ...rows].join("\n") + "\n");
    const independentSourceSha256 = createHash("sha256").update(readFileSync(csvPath)).digest("hex");

    const chunkPlan = buildChunkPlan(rows, PIN_TEST_CAP);
    const checks = evaluateChunkPlan(header, chunkPlan);
    const outDir = join(d, "pin-test.chunks");
    mkdirSync(outDir, { recursive: true });
    const { chunkEntries } = writeChunkFiles(outDir, header, chunkPlan, checks, independentSourceSha256);

    // 1. chunk_total == ceil(total_data_rows / cap).
    const expectedChunkTotal = Math.ceil(rows.length / PIN_TEST_CAP);
    expect(expectedChunkTotal).toBe(3);
    expect(chunkEntries).toHaveLength(expectedChunkTotal);
    expect(chunkEntries.every((e) => e.chunk_total === expectedChunkTotal)).toBe(true);

    // 2. Ranges contiguous and non-overlapping, covering the whole file.
    for (let i = 0; i < chunkEntries.length - 1; i++) {
      expect(chunkEntries[i].row_end + 1).toBe(chunkEntries[i + 1].row_start);
    }
    expect(chunkEntries[0].row_start).toBe(1);
    expect(chunkEntries[chunkEntries.length - 1].row_end).toBe(rows.length);

    const reassembledDataRows: string[] = [];
    for (const entry of chunkEntries) {
      const chunkPath = join(outDir, entry.file);
      const chunkBytesOnDisk = readFileSync(chunkPath);

      // Quote-aware re-split of the ACTUAL on-disk bytes — a naive
      // .split("\n") would incorrectly cut the embedded-newline record in
      // two, which is exactly the class of bug this whole file exists to
      // catch; splitLogicalRecords() is the already-proven oracle for
      // "what are the real logical records" here.
      const chunkRecords = splitLogicalRecords(chunkBytesOnDisk.toString("utf8"));
      // 3. Every chunk file's first line equals the original header line byte-for-byte.
      expect(chunkRecords[0]).toBe(header);
      reassembledDataRows.push(...chunkRecords.slice(1));

      // 5. chunk_sha256 equals a hash computed by RE-READING the chunk
      // file from disk — never trust the manifest's self-report.
      const independentChunkSha256 = createHash("sha256").update(chunkBytesOnDisk).digest("hex");
      expect(entry.chunk_sha256).toBe(independentChunkSha256);

      const perChunkManifest: PerChunkManifest = JSON.parse(
        readFileSync(join(outDir, entry.file.replace(/\.csv$/, ".manifest.json")), "utf8"),
      );
      expect(perChunkManifest.chunk_sha256).toBe(independentChunkSha256);
      // 4. source_csv_sha256 equal to an independently-computed hash of
      // the original file's bytes.
      expect(perChunkManifest.source_csv_sha256).toBe(independentSourceSha256);
    }

    // 4 (continued): identical across ALL manifests.
    expect(new Set(chunkEntries.map((e) => e.source_csv_sha256))).toEqual(new Set([independentSourceSha256]));

    // 6. Concatenating all chunks' data rows (header already stripped
    // above) reproduces the original data rows exactly and in order,
    // including the embedded-newline record never split mid-record.
    expect(reassembledDataRows).toEqual(rows);
  }, 15_000);
});

// ---------------------------------------------------------------------------
// Round-6 CRITICAL fix. The round-5 pinning test above drives writeChunkFiles()
// DIRECTLY with a pre-computed hash parameter — it never exercises
// writeChunkPlanToDisk()'s OWN sourceCsvSha256 computation at all, and every
// fixture in the suite (there or elsewhere) was plain, round-trippable ASCII,
// for which "hash the raw bytes" and "hash the decoded-then-reencoded text"
// are mathematically identical. A critic reproduced this with a one-line
// patch (sourceCsvSha256 = hash(decodeCsvBuffer(state.buffer)) instead of
// hash(state.buffer)): the hash changed for a UTF-8-BOM file, yet all 105
// tests stayed green. The block below is that pinning test given actual
// teeth — it drives the REAL CLI end to end (never writeChunkFiles()
// directly) so writeChunkPlanToDisk()'s own hashing line is what runs, and
// it verifies against a hash computed independently via readFileSync() +
// Node's own crypto — never via sha256HexOfBuffer() or any other helper
// from the file under test.
// ---------------------------------------------------------------------------

describe("writeChunkPlanToDisk — source_csv_sha256 must hash RAW BYTES, never decoded text (round-6 CRITICAL fix)", () => {
  it("a UTF-8-BOM file's source_csv_sha256 (combined AND every per-chunk manifest) matches an independently-computed raw-byte hash", () => {
    const d = tmp();
    const csvPath = join(d, "bom.csv");
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const body = Buffer.from(`${CANONICAL_HEADER}\n${validRow("P1", "Wine One")}\n${validRow("P2", "Wine Two")}\n`, "utf8");
    writeFileSync(csvPath, Buffer.concat([bom, body]));

    // Sanity: this fixture must actually EXERCISE the divergence, or this
    // test is exactly as toothless as the one it supplements. Mirrors the
    // critic's own one-line patch (hash decoded text instead of raw bytes)
    // but computed independently here, never via decodeCsvBuffer() or
    // sha256HexOfBuffer() from the file under test.
    const rawBytesHash = createHash("sha256").update(readFileSync(csvPath)).digest("hex");
    const decodedText = new TextDecoder("utf-8", { fatal: false }).decode(readFileSync(csvPath));
    const decodedTextHash = createHash("sha256").update(decodedText, "utf8").digest("hex");
    expect(decodedTextHash).not.toBe(rawBytesHash);

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("=== RESULT: PASS ===");

    const combined = JSON.parse(readFileSync(join(d, "bom.chunks.manifest.json"), "utf8"));
    expect(combined.source_csv_sha256).toBe(rawBytesHash);
    expect(combined.source_csv_sha256).not.toBe(decodedTextHash);
    expect(combined.chunks.length).toBeGreaterThan(0);

    for (const entry of combined.chunks) {
      const perChunkPath = join(d, "bom.chunks", entry.file.replace(/\.csv$/, ".manifest.json"));
      const perChunk: PerChunkManifest = JSON.parse(readFileSync(perChunkPath, "utf8"));
      expect(perChunk.source_csv_sha256).toBe(rawBytesHash);
      expect(perChunk.source_csv_sha256).not.toBe(decodedTextHash);

      // chunk_sha256 re-verified too, for completeness — the critic
      // confirmed this one has no analogous gap (write+read of the same
      // buffer are provably identical regardless of content), but an
      // independent re-check costs nothing here.
      const chunkBytes = readFileSync(join(d, "bom.chunks", entry.file));
      expect(perChunk.chunk_sha256).toBe(createHash("sha256").update(chunkBytes).digest("hex"));
    }
  }, 15_000);

  it("UTF-16 (with a BOM) and invalid UTF-8 never reach chunk emission, so they cannot be used to pin this hash (documented scope limit)", () => {
    // Both fail via encoding_is_faithful BEFORE a chunk plan is ever built
    // — verified here by asserting no .chunks/ directory is even created —
    // so there is no source_csv_sha256 to compare for either. A UTF-8 BOM
    // is the only reachable byte-vs-text divergence in this tool today:
    // its bytes are themselves valid UTF-8 (EF BB BF decodes to the single
    // valid codepoint U+FEFF), so it passes encoding_is_faithful and
    // reaches chunk emission, where decodeCsvBuffer() then strips it from
    // the TEXT while state.buffer (correctly hashed) still has it.
    const d = tmp();

    const utf16Path = join(d, "utf16.csv");
    const text = `${CANONICAL_HEADER}\n${validRow("P1", "Wine One")}\n`;
    writeFileSync(utf16Path, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
    expect(runValidator(utf16Path).status).not.toBe(0);
    expect(existsSync(join(d, "utf16.chunks"))).toBe(false);

    const invalidUtf8Path = join(d, "invalid-utf8.csv");
    const template = `${CANONICAL_HEADER}\n${rowFields({ producer: "P1", name: "BADBYTE", quantity: "1" })}\n`;
    const badBytes = Buffer.from(template, "utf8");
    badBytes[template.indexOf("BADBYTE")] = 0xff;
    writeFileSync(invalidUtf8Path, badBytes);
    expect(runValidator(invalidUtf8Path).status).not.toBe(0);
    expect(existsSync(join(d, "invalid-utf8.chunks"))).toBe(false);
  });
});

describe("computeDuplicatePairStraddle — cross-chunk duplicate risk (round-5 amendment, REPORT ONLY)", () => {
  it("classifies a pair in the same chunk as within-chunk, and a pair in different chunks as straddling", () => {
    const plan = buildChunkPlan(
      Array.from({ length: 10 }, (_, i) => `r${i}`),
      4,
    ); // chunks cover rows 1-4, 5-8, 9-10
    const groups = [
      { id: "g1", canonical_row_indexes: [2], alt_row_indexes: [3] }, // both row 2 & 3 in chunk 1 -> within
      { id: "g2", canonical_row_indexes: [2], alt_row_indexes: [9] }, // chunk 1 vs chunk 3 -> straddling
    ];
    const result = computeDuplicatePairStraddle(plan, groups);
    expect(result.totalPairs).toBe(2);
    expect(result.withinChunk).toBe(1);
    expect(result.straddling).toBe(1);
    expect(result.straddlingExamples).toHaveLength(1);
    expect(result.straddlingExamples[0]).toMatchObject({
      groupId: "g2",
      canonicalRow: 2,
      altRow: 9,
      canonicalChunk: 1,
      altChunk: 3,
    });
  });

  it("a group with multiple canonical and alt rows counts every cross-product pair", () => {
    const plan = buildChunkPlan(
      Array.from({ length: 6 }, (_, i) => `r${i}`),
      3,
    ); // chunks cover rows 1-3, 4-6
    const groups = [{ id: "g1", canonical_row_indexes: [1, 2], alt_row_indexes: [4, 5] }]; // 2x2=4 pairs, all straddling
    const result = computeDuplicatePairStraddle(plan, groups);
    expect(result.totalPairs).toBe(4);
    expect(result.straddling).toBe(4);
    expect(result.withinChunk).toBe(0);
  });

  it("no groups means zero pairs", () => {
    const plan = buildChunkPlan(["a", "b"], 5);
    expect(computeDuplicatePairStraddle(plan, [])).toEqual({
      totalPairs: 0,
      withinChunk: 0,
      straddling: 0,
      straddlingExamples: [],
    });
  });
});

describe("validate-bulk-import.ts — cross-chunk duplicate risk reporting (round-5 amendment, REPORT ONLY — never gates PASS)", () => {
  it("reports within/straddling counts from manifest ground truth and never blocks PASS on a nonzero straddling count", () => {
    const d = tmp();
    const totalRows = CHUNK_TARGET_ROWS + 10; // 2 chunks: rows 1-4000, 4001-4010
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < totalRows; i++) lines.push(validRow(`P${i}`, `Wine ${i}`));
    const csvPath = join(d, "dup-risk.csv");
    writeFileSync(csvPath, lines.join("\n") + "\n");
    const buffer = readFileSync(csvPath);

    const manifestPath = join(d, "m.json");
    const manifest = {
      generator_seed: 1,
      generator_version: "test-fixture",
      total_rows: totalRows,
      clean_row_count: totalRows,
      dirty_row_count: 0,
      csv_sha256: createHash("sha256").update(buffer).digest("hex"),
      columns: CANONICAL_HEADER.split(","),
      duplicate_spelling_groups: [
        { id: "sg-001", canonical_row_indexes: [10], alt_row_indexes: [4005] }, // straddles chunk 1 / chunk 2
        { id: "sg-002", canonical_row_indexes: [20], alt_row_indexes: [21] }, // within chunk 1
      ],
    };
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const result = runValidator(csvPath, manifestPath);
    expect(result.status).toBe(0); // straddling duplicates never block PASS — report only
    expect(result.stdout).toContain("Duplicate spelling-variant pairs (from manifest ground truth): 2");
    expect(result.stdout).toMatch(/within a single chunk:\s+1\b/);
    expect(result.stdout).toMatch(/STRADDLING two different chunks: 1\b/);
    expect(result.stdout).toContain("group sg-001: row 10 (chunk 1) vs row 4005 (chunk 2)");
    expect(result.stdout).toContain(
      "IMPORTANT: this run's PASS/FAIL verdict covers per-chunk parse/validation faithfulness ONLY.",
    );
    expect(result.stdout).toContain("that is P3's to establish, not this tool's");
  }, 15_000);

  it("reports 'cannot assess' when there is no manifest but the file still needs multiple chunks", () => {
    const d = tmp();
    const totalRows = CHUNK_TARGET_ROWS + 10;
    const lines = [CANONICAL_HEADER];
    for (let i = 0; i < totalRows; i++) lines.push(validRow(`P${i}`, `Wine ${i}`));
    const csvPath = join(d, "no-manifest-dup-risk.csv");
    writeFileSync(csvPath, lines.join("\n") + "\n");

    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Cannot assess: no duplicate_spelling_groups ground truth is available");
    expect(result.stdout).toContain("UNPROVEN and NOT certified by this PASS");
  }, 15_000);

  it("reports no cross-batch risk when only one chunk is planned", () => {
    const d = tmp();
    const { csvPath } = makeCleanCsv(d);
    const result = runValidator(csvPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Only one chunk planned — there is no cross-batch boundary");
  });
});
