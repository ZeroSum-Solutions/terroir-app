import { afterEach, describe, expect, it } from "vitest";
import { requestKeyFor, settleRequestKey, type Sent } from "./setup-api";

const body = { businessName: "North", venueName: "Bar", places: [] };
const refused = (status: number, code: string): Sent<unknown> => ({ ok: false, status, code, message: "" });

afterEach(() => sessionStorage.clear());

describe("request keys after an answer", () => {
  it("drops the key after a refusal, so a lost-access replay is never sent again", () => {
    const first = requestKeyFor("create", body);
    settleRequestKey("create", refused(403, "SETUP_NOT_OWNER"));
    expect(requestKeyFor("create", body)).not.toBe(first);
  });

  it("drops the key after a success", () => {
    const first = requestKeyFor("create", body);
    settleRequestKey("create", { ok: true, data: {} });
    expect(requestKeyFor("create", body)).not.toBe(first);
  });

  it.each([
    [0, "OFFLINE"], [401, "HTTP_401"], [408, "SETUP_REQUEST_TIMEOUT"], [429, "HTTP_429"], [502, "SETUP_UNREADABLE"], [503, "SETUP_BUSY"], [503, "SETUP_UNAVAILABLE"],
  ])("keeps the key while the outcome is unknown (%i %s)", (status, code) => {
    const first = requestKeyFor("create", body);
    settleRequestKey("create", refused(status, code));
    expect(requestKeyFor("create", body)).toBe(first);
  });
});
