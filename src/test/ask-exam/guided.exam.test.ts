import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadV1, loadV2, sha256, v1Bytes, V1_SHA256, type Erratum } from "./exam-files.test-helper";
import { observeGuided } from "./guided-observe.test-helper";
import { formatSummary, scoreExam, type Exam } from "./score";

/** Items the guided model passes on main (v1 28/67, v2 21/67). A later branch may pass more; none may stop passing. */
const V1_PASSING = "A05,A16,A20,B01,B03,B04,B05,B06,B07,B09,C01,C02,C03,E01,E02,E04,E05,F01,F04,F05,F06,F11,F13,F14,F15,F17,F18,F19".split(",");
const V2_PASSING = "A05,A06,A10,A20,B01,B03,B04,B06,B09,C01,C02,C03,F02,F03,F04,F05,F10,F11,F13,F14,F17".split(",");

const walk = (root: unknown, path: string[]) => path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], root);

/** The value at a path, or null when any step is absent (an erratum that adds a field records `from: null`). */
const walkOrNull = (root: unknown, path: string[]) => path.reduce<unknown>((node, key) => ((node as Record<string, unknown> | null | undefined)?.[key] ?? null), root);

function applyErratum(exam: Exam, erratum: Erratum) {
  const item = exam.items.find((entry) => entry.id === erratum.id);
  if (!item) throw new Error(`erratum names unknown item ${erratum.id}`);
  const parent = walk(item, erratum.path.slice(0, -1)) as Record<string, unknown>;
  parent[erratum.path.at(-1) as string] = structuredClone(erratum.to);
}

describe("ask exam files", () => {
  it("keeps v1 byte for byte", () => {
    expect(sha256(v1Bytes())).toBe(V1_SHA256);
  });

  it("v2 is v1 plus its listed errata and nothing else", () => {
    const v2 = loadV2();
    expect(v2.parent.sha256).toBe(V1_SHA256);
    const rebuilt = loadV1();
    for (const erratum of v2.errata) {
      expect(erratum.reason.length).toBeGreaterThan(40);
      if (erratum.kind !== "name") expect(walkOrNull(rebuilt.items.find((i) => i.id === erratum.id), erratum.path)).toEqual(erratum.from);
      applyErratum(rebuilt, erratum);
    }
    const { errata: _errata, parent: _parent, name: _name, ...rest } = v2;
    const { name: _v1Name, ...v1Rest } = rebuilt;
    expect(rest).toEqual(v1Rest);
  });

  // v1 is frozen and keeps the two public names it was written with; v2 and every other file must not.
  const REAL_NAMES = /panisse|monte bello/i;
  const here = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
  const emailDomains = (text: string) => [...text.matchAll(/[\w.+-]+@([\w.-]*\w)/g)].map((m) => m[1]);

  it("v2 carries no real name, address, path or link", () => {
    const text = JSON.stringify(loadV2());
    expect(text).not.toMatch(/\/Users\/|\/home\/|https?:\/\//i);
    expect(text).not.toMatch(REAL_NAMES);
    expect(emailDomains(text)).toEqual(["example.com"]);
  });

  it("v1 carries no path, link or email beyond example.com, and the test files carry no real name", () => {
    const text = v1Bytes().toString("utf8");
    expect(text).not.toMatch(/\/Users\/|\/home\/|https?:\/\//i);
    expect(new Set(emailDomains(text))).toEqual(new Set(["example.com"]));
    // guided.exam.test.ts holds the denylist itself, so it is the one file left out.
    for (const name of ["score.ts", "score.test.ts", "guided-observe.test-helper.ts", "exam-files.test-helper.ts"]) {
      expect(here(name)).not.toMatch(REAL_NAMES);
    }
  });

  it("the email check catches a look-alike domain", () => {
    expect(emailDomains("write to a@example.com-phish.net")).toEqual(["example.com-phish.net"]);
  });
});

describe("guided lane baseline (no model, no database)", () => {
  for (const [label, load, passing] of [["v1", loadV1, V1_PASSING], ["v2", loadV2, V2_PASSING]] as const) {
    it(`${label}: no wrong writes, no invented stock, nothing that passed stops passing`, async () => {
      const exam = load();
      const summary = scoreExam(exam, await observeGuided(exam), "guided");
      console.info(`${label} ${formatSummary(summary)}`);
      expect(summary.total).toBe(67);
      expect(summary.wrongWrites).toBe(0);
      expect(summary.inventedStock).toBe(0);
      expect(summary.items.filter((s) => s.pass).map((s) => s.id)).toEqual(expect.arrayContaining(passing));
    });
  }
});
