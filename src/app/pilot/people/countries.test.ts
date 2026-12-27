import { describe, expect, it } from "vitest";

import { ageAnswerSchema } from "@/domains/pilot/people/port";
import { countries } from "./countries";

describe("countries", () => {
  it("names each code once, in the order of the names, and the port takes every one", () => {
    const list = countries();
    expect(new Set(list.map(({ code }) => code)).size).toBe(249);
    expect(list).toHaveLength(249);
    for (const { code, name } of list) {
      expect(ageAnswerSchema.safeParse({ oldEnough: true, ruleVersion: "age-1", country: code }).success, code).toBe(true);
      expect(name, code).not.toBe(code);
    }
    const names = list.map(({ name }) => name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
  });
});
