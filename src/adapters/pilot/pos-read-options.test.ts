import { describe, expect, it } from "vitest";
import { posTestFilesEnabled, readPosUntil } from "./pos-read-options";

const now = Date.parse("2026-12-22T12:00:00Z");
const ask = (query: string) => readPosUntil(new Request(`http://localhost/api/pilot/pos?businessId=a${query}`), now);

describe("older sales period", () => {
  it("reads the latest days unless one valid past date is given", () => {
    expect(ask("")).toEqual({ kind: "ok", until: null });
    expect(ask("&until=2026-11-07T12:00:00.000Z")).toEqual({ kind: "ok", until: "2026-11-07T12:00:00.000Z" });
    expect(ask("&until=2026-11-07T12:00:00%2B01:00")).toEqual({ kind: "ok", until: "2026-11-07T11:00:00.000Z" });
    for (const query of ["&until=", "&until=yesterday", "&until=2026-11-07", "&until=2027-01-01T00:00:00Z", "&until=0002-01-01T00:00:00Z", "&until=2026-11-07T12:00:00Z&until=2026-10-07T12:00:00Z"]) expect(ask(query)).toEqual({ kind: "invalid" });
  });
});

describe("made-up sales file tools", () => {
  it("are off unless this is the demo on a local database", () => {
    const local = "http://127.0.0.1:54321";
    expect(posTestFilesEnabled({ TERROIR_AGENT_MODEL: "guided-demo", NEXT_PUBLIC_SUPABASE_URL: local })).toBe(true);
    for (const env of [{}, { NEXT_PUBLIC_SUPABASE_URL: local }, { TERROIR_AGENT_MODEL: "live", NEXT_PUBLIC_SUPABASE_URL: local }, { TERROIR_AGENT_MODEL: "guided-demo" }, { TERROIR_AGENT_MODEL: "guided-demo", NEXT_PUBLIC_SUPABASE_URL: "https://project.example.com" }]) expect(posTestFilesEnabled(env)).toBe(false);
  });
});
