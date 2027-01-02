import { describe, expect, it } from "vitest";

import { dateWords, SEEN_BY, sourceLine, starWords, startWords, tastingWords, vintageWords } from "./story-words";
import { uuid } from "./story.test-helper";

describe("the words of a story", () => {
  it("says a date only as exactly as it is known", () => {
    const dates = [null, "1998", "1998-03", "1998-03-12", "2026-12-26T23:30:00.000000Z"] as const;
    expect(dates.map((date) => dateWords(date, "en-GB", "Europe/Rome"))).toEqual(["Date unknown", "1998", "March 1998", "12 March 1998", "27 December 2026"]);
    expect(dateWords("1998-03", "th-TH")).toContain("1998");
    // A day is the same day everywhere.
    expect(dateWords("1998-03-12", "en-GB", "Pacific/Honolulu")).toBe("12 March 1998");
  });

  it("gives a tasting's start by the clock where it is", () => {
    expect(startWords({ startsLocal: "2027-01-10T19:00", timeZone: "America/New_York" }, "en-GB")).toBe("10 January 2027 at 19:00, New York time");
  });

  it("says of a tasting that it is still to come, until it starts", () => {
    const startsAt = "2027-01-11T00:00:00.000000Z", start = Date.parse(startsAt);
    expect([start - 1, start, start + 1].map((now) => tastingWords({ startsAt }, now))).toEqual(["Coming tasting", "Tasting", "Tasting"]);
  });

  it("names vintages and stars", () => {
    const [old, young, none] = [{ editionId: uuid(1), vintage: 2015 }, { editionId: uuid(2), vintage: 2016 }, { editionId: uuid(3), vintage: "non_vintage" as const }];
    expect([[], [old], [old, young], [old, none], [none]].map(vintageWords)).toEqual(["", "vintage 2015", "vintage 2015, 2016", "vintage 2015, non-vintage", "non-vintage"]);
    expect([starWords(9), starWords(10)]).toEqual(["4.5 out of 5 stars", "5 out of 5 stars"]);
  });

  it("tells a person who can see what is theirs, and how sure a source is", () => {
    expect(SEEN_BY).toEqual({ everyone: "Yours, open to everyone", members: "Yours, for members", followers: "Yours, for your followers", only_me: "Only you can see this" });
    const notes = (["high", "medium", "low"] as const).map((confidence) => sourceLine({ state: "outside", source: "x", link: null, confidence }).note);
    expect(notes).toEqual(["Checked", "From its source, not checked", "Not checked yet"]);
  });

  it("gives no page for a person whose name is hidden or who left", () => {
    expect(sourceLine({ state: "hidden", memberId: uuid(1) })).toEqual({ words: "Name hidden", href: null, note: null });
    expect(sourceLine({ state: "former" })).toEqual({ words: "Former member", href: null, note: null });
  });
});
