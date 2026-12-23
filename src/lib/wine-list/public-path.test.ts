import { describe, expect, it } from "vitest";
import { publicListPath } from "./public-path";

describe("publicListPath", () => {
  it("leaves an ordinary address as it is", () => expect(publicListPath("house-list")).toBe("/list/house-list"));

  it("keeps the whole name in one path segment", () => {
    const slug = "chef's list/late?by=glass#50% off é";
    const url = new URL(publicListPath(slug), "https://example.test");
    expect(url.search + url.hash).toBe("");
    const segments = url.pathname.split("/");
    expect(segments).toHaveLength(3);
    expect(decodeURIComponent(segments[2])).toBe(slug);
  });
});
