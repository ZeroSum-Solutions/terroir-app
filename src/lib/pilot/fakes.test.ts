// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { pilotFakesOn } from "./fakes";

afterEach(() => { vi.unstubAllEnvs(); });

it.each<[string, Record<string, string | undefined>, boolean]>([
  ["a development server started with it on", {}, true],
  ["a production build", { NODE_ENV: "production" }, false],
  ["a test run", { NODE_ENV: "test" }, false],
  ["CI", { CI: "1" }, false], ["CI on its own runner", { CI: "true" }, false], ["CI set to anything", { CI: "false" }, false],
  ["another value", { TERROIR_PILOT_FAKES: "true" }, false],
  ["no value", { TERROIR_PILOT_FAKES: undefined }, false],
])("is right for %s", (_where, change, on) => {
  for (const [name, value] of Object.entries({ NODE_ENV: "development", TERROIR_PILOT_FAKES: "on", CI: undefined, ...change })) vi.stubEnv(name, value);
  expect(pilotFakesOn()).toBe(on);
});
