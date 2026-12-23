import { describe, expect, it } from "vitest";
import { publicListPath, slugProblem } from "./public-path";

describe("publicListPath", () => {
  it("leaves an ordinary address as it is", () => expect(publicListPath("house-list")).toBe("/list/house-list"));

  it("keeps the whole name in one path segment", () => {
    const slug = "chef's list/late?by=glass#50% off é";
    const url = new URL(publicListPath(slug)!, "https://example.test");
    expect(url.search + url.hash).toBe("");
    const segments = url.pathname.split("/");
    expect(segments).toHaveLength(3);
    expect(decodeURIComponent(segments[2])).toBe(slug);
  });

  it("gives no address where guests would find no list", () => {
    for (const slug of [null, undefined, "", ".", "..", "d", "ab"]) expect(publicListPath(slug), String(slug)).toBeNull();
    expect(publicListPath("bar")).toBe("/list/bar");
  });
});

describe("slugProblem", () => {
  it("takes 3 to 50 lowercase letters, numbers and single hyphens", () => {
    for (const slug of ["bar", "a-1", "spring-2026", "a".repeat(50)]) expect(slugProblem(slug), slug).toBeNull();
  });

  it.each([["", "Slug must not be empty."], ["ab", "Slug must be at least 3 characters."], [".", "Slug must contain only lowercase letters, numbers, and hyphens."], ["..", "Slug must contain only lowercase letters, numbers, and hyphens."],
    ["Bar list", "Slug must contain only lowercase letters, numbers, and hyphens."], ["a--b", "Slug must contain only lowercase letters, numbers, and hyphens."], ["a".repeat(51), "Slug must be 50 characters or fewer."]])("refuses %j", (slug, words) => {
    expect(slugProblem(slug)).toBe(words);
  });
});
