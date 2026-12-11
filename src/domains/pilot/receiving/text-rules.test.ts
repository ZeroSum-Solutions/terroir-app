import { describe, expect, it } from "vitest";

import {
  codePointLength,
  hasControlCharacters,
  hasLoneSurrogate,
  isBtrimmed,
  isLedgerText,
} from "./text-rules";

describe("isBtrimmed", () => {
  it("accepts a value wrapped in whitespace Postgres does not strip", () => {
    // btrim() with no second argument removes ASCII spaces only, so a tab or a
    // non-breaking space survives it and the value is stored as written.
    expect(isBtrimmed("\tINV-1\t")).toBe(true);
    expect(isBtrimmed("\u00a0INV-1\u00a0")).toBe(true);
  });

  it("rejects a value Postgres would strip spaces from", () => {
    expect(isBtrimmed(" INV-1")).toBe(false);
    expect(isBtrimmed("INV-1 ")).toBe(false);
  });
});

describe("hasControlCharacters", () => {
  it.each([
    ["a C0 control", "INV\u0001"],
    ["a newline", "INV\n1"],
    ["DEL", "INV\u007f"],
    ["a C1 control", "INV\u0085"],
    ["the top of the C1 block", "INV\u009f"],
  ])("detects %s", (_label, value) => {
    expect(hasControlCharacters(value)).toBe(true);
  });

  it("leaves ordinary text alone", () => {
    expect(hasControlCharacters("Château Margaux \u00a0 2019")).toBe(false);
  });
});

describe("codePointLength", () => {
  it("counts an astral character once, as char_length does", () => {
    expect(codePointLength("\u{1f377}")).toBe(1);
    expect("\u{1f377}".length).toBe(2);
  });
});

describe("hasLoneSurrogate", () => {
  it("accepts a well-formed surrogate pair", () => {
    expect(hasLoneSurrogate("\u{1f377}")).toBe(false);
  });

  it.each([
    ["a lone high surrogate", "INV\ud83c"],
    ["a lone low surrogate", "INV\udf77"],
    ["a high surrogate followed by text", "\ud83cINV"],
  ])("detects %s", (_label, value) => {
    expect(hasLoneSurrogate(value)).toBe(true);
  });
});

describe("isLedgerText", () => {
  it("measures the bound in characters, not code units", () => {
    expect(isLedgerText("\u{1f377}".repeat(400), 400)).toBe(true);
    expect(isLedgerText("\u{1f377}".repeat(401), 400)).toBe(false);
  });

  it("rejects an empty value", () => {
    expect(isLedgerText("", 400)).toBe(false);
  });

  it("rejects a value the database could not encode", () => {
    expect(isLedgerText("INV\ud83c", 400)).toBe(false);
  });
});
