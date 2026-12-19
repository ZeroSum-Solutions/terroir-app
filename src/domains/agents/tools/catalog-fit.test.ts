import { describe, expect, it } from "vitest";

import { fittingFor, loose, paired, pairedFitting } from "./catalog-fit";

/**
 * `fittingFor` finds the query words a name word fits through indexes, so a
 * long query against a catalog of long names stays fast. It must answer
 * exactly as `loose` does, pair by pair, and `pairedFitting` exactly as
 * `paired`. Random words, the same on every run; all of them synthetic.
 */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASES = ["reserve", "reserva", "rose", "rosemary", "estate", "exemple", "blancs", "lot", "de", "the", "wine", "28", "2019",
  "甲州", "speciale", "cuvee", "a", "chardonnayreserveextra", "synthetic", "brut"];
const LETTERS = "aeirstnoclmé州";

/** A base word, sometimes cut, lengthened, slipped once or twice, or swapped, so most pairs are near misses. */
function wordFrom(next: () => number, base = BASES[Math.floor(next() * BASES.length)]): string {
  let word = base;
  const edits = Math.floor(next() * 4);
  for (let n = 0; n < edits; n += 1) {
    const at = Math.floor(next() * (word.length + 1));
    const letter = LETTERS[Math.floor(next() * LETTERS.length)];
    const kind = Math.floor(next() * 5);
    if (kind === 0) word = word.slice(0, at) + letter + word.slice(at);
    else if (kind === 1 && word.length > 1) word = word.slice(0, at) + word.slice(at + 1);
    else if (kind === 2) word = word.slice(0, at) + letter + word.slice(at + 1);
    else if (kind === 3 && at + 1 < word.length) word = word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2);
    else word = word.slice(0, Math.max(1, at));
  }
  return word.length > 0 ? word : "a";
}

describe("fittingFor answers as loose does", () => {
  it("agrees with loose on every pair of random near-miss words (300 queries, 60 name words each)", () => {
    const next = seeded(4107);
    let pairs = 0;
    let fits = 0;
    const wrong: string[] = [];
    for (let round = 0; round < 300; round += 1) {
      const query = [...new Set(Array.from({ length: 1 + Math.floor(next() * 8) }, () => wordFrom(next)))];
      const fitting = fittingFor(query);
      for (let n = 0; n < 60; n += 1) {
        // Half the name words are a query word with a few edits, so many pairs are slips, starts or near misses.
        const nameWord = next() < 0.5 ? wordFrom(next, query[Math.floor(next() * query.length)]) : wordFrom(next);
        const found = fitting(nameWord);
        for (const word of query) {
          pairs += 1;
          const expected = loose(word, nameWord);
          if (expected) fits += 1;
          if (found.has(word) !== expected) wrong.push(`${word} / ${nameWord}: loose ${expected}`);
        }
      }
    }
    expect({ wrong: wrong.length, examples: wrong.slice(0, 10) }).toEqual({ wrong: 0, examples: [] });
    // Enough of the pairs fit for the sweep to test the fits as well as the misses.
    expect(fits).toBeGreaterThan(pairs / 20);
  });

  it("agrees with loose on long words compared directly, and on slips at the edge of the index", () => {
    const long = "chardonnayreserveextra";
    const near = [long, `${long}s`, long.slice(0, -1), long.slice(0, -2), `x${long}`, long.replace("ye", "ey"), long.replace("reserve", "reservx"),
      "chardonnayreserve", "chardonnayreserveextr", "abcdefghijklmnopq", "abcdefghijklmnopqrs", "abcdefghijklmnopqr", "abdcefghijklmnopq"];
    const fitting = fittingFor(near);
    for (const nameWord of near) for (const word of near) expect([word, nameWord, fitting(nameWord).has(word)]).toEqual([word, nameWord, loose(word, nameWord)]);
  });

  it("pairs as paired does", () => {
    const next = seeded(88);
    for (let round = 0; round < 300; round += 1) {
      const left = [...new Set(Array.from({ length: 1 + Math.floor(next() * 6) }, () => wordFrom(next)))];
      const right = [...new Set(Array.from({ length: 1 + Math.floor(next() * 6) }, () => wordFrom(next)))];
      expect(pairedFitting(left, right, fittingFor(left))).toBe(paired(left, right, loose));
    }
  });
});
