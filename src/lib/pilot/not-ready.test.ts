// @vitest-environment node
import { expect, it } from "vitest";
import { notReady } from "./not-ready";

it("answers 503 with a code and plain words, and is never stored", async () => {
  const response = notReady();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ code: "not_ready", message: "This part of Terroir is not ready yet." });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("vary")).toBe("Cookie");
});
