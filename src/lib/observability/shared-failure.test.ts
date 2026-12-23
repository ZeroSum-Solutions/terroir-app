// @vitest-environment node
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observePilotFailures } from "./failure-observer";
import { memorySink } from "./failure-report";
import { serve } from "./observed-server.test-helper";

vi.mock("server-only", () => ({}));

const root = join(process.cwd(), "src/app/api/pilot");
const routes = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("route.ts")).sort();

const sink = memorySink();
let stop: () => void;
beforeEach(() => { sink.records.length = 0; stop = observePilotFailures(sink); vi.resetModules(); });
afterEach(() => stop());

/** Answers 503 after shared scope code, loaded beside whatever is already loaded, notes an error. */
async function noteFromSharedCode() {
  const { noteSharedFailure } = await import("./shared-failure");
  const server = await serve(() => {
    noteSharedFailure(new RangeError("private"));
    return new Response("", { status: 503 });
  });
  try { await fetch(`${server.origin}/api/pilot/stock`); } finally { await server.close(); }
  return sink.records.map((record) => record.errorName);
}

describe("notes from code that live suites also load", () => {
  it("changes nothing when no route connected them", async () => {
    expect(await noteFromSharedCode()).toEqual(["HandledFailureError"]);
  });

  it("finds the pilot routes", () => expect(routes.length).toBeGreaterThan(30));

  it.each(routes)("reaches the record from %s loaded alone", async (file) => {
    await import(/* @vite-ignore */ join(root, file));
    expect(await noteFromSharedCode(), "import noteFailure in this route and call it where it answers 503").toEqual(["RangeError"]);
  }, 20_000);
});
